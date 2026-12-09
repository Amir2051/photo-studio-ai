import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const TOKEN = /^[A-Za-z0-9_-]{32,96}$/;
const DEVICE_TYPES = new Set(['phone', 'tablet', 'laptop', 'camera', 'microphone', 'other']);
const STATUSES = new Set(['pending', 'approved', 'revoked']);
const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const send = (res, status, body) => {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(JSON.stringify(body));
};
async function body(req, max = 8192) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw Object.assign(new Error('Request body is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw Object.assign(new Error('Request body must be a JSON object.'), { status: 400 });
  }
}
function bearer(req) {
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(req.headers.authorization || '');
  return match?.[1] || '';
}

export function createDeviceRegistry({
  dbPath = process.env.GUEST_DEVICE_DB_PATH || './data/devices.sqlite',
  supabaseUrl = process.env.SUPABASE_URL || '',
  supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY || '',
  fetchImpl = globalThis.fetch,
  now = Date.now,
  challengeTtlMs = 5 * 60_000,
} = {}) {
  const path = dbPath === ':memory:' ? ':memory:' : resolve(dbPath);
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;',
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS device_pairing_challenges (
      id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL, consumed_at INTEGER, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS registered_devices (
      id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, name TEXT NOT NULL,
      device_type TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK(status IN ('pending','approved','revoked')),
      credential_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, last_seen_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS registered_devices_owner_created ON registered_devices(owner_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS pairing_challenges_expiry ON device_pairing_challenges(expires_at);
  `);

  async function verifyUser(accessToken) {
    if (!supabaseUrl || !supabasePublishableKey)
      throw Object.assign(new Error('Device registry authentication is not configured.'), {
        status: 503,
      });
    const response = await fetchImpl(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { apikey: supabasePublishableKey, authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok)
      throw Object.assign(new Error('The sign-in session is invalid or expired.'), { status: 401 });
    const user = await response.json();
    if (typeof user.id !== 'string' || !user.id)
      throw Object.assign(new Error('The sign-in session is invalid.'), { status: 401 });
    return user.id;
  }
  const findDevice = db.prepare(
    'SELECT id, owner_user_id, name, device_type, capabilities_json, status, created_at, updated_at, last_seen_at FROM registered_devices WHERE id = ? AND owner_user_id = ?',
  );
  const publicDevice = (row) => ({
    id: row.id,
    name: row.name,
    deviceType: row.device_type,
    capabilities: JSON.parse(row.capabilities_json),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSeenAt: row.last_seen_at,
  });

  async function authenticateDevice(credential) {
    if (typeof credential !== 'string' || !TOKEN.test(credential)) return null;
    const row = db.prepare(`SELECT id, owner_user_id, name, device_type, capabilities_json, status FROM registered_devices WHERE credential_hash = ?`).get(hash(credential));
    if (!row || row.status !== 'approved') return null;
    const seenAt = now();
    db.prepare('UPDATE registered_devices SET last_seen_at = ?, updated_at = ? WHERE id = ?').run(seenAt, seenAt, row.id);
    return { id: row.id, ownerUserId: row.owner_user_id, name: row.name, deviceType: row.device_type, capabilities: JSON.parse(row.capabilities_json), status: row.status, lastSeenAt: seenAt };
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/devices')) return false;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-max-age': '600',
      });
      res.end();
      return true;
    }
    try {
      const accessToken = bearer(req);
      let userId = '';
      if (accessToken && url.pathname !== '/api/devices/me') userId = await verifyUser(accessToken);

      if (req.method === 'POST' && url.pathname === '/api/devices/pairing-challenges') {
        if (!userId) return (send(res, 401, { error: 'Sign in to pair a device.' }), true);
        const input = await body(req, 2048);
        const id = token(18),
          pairingToken = token();
        const createdAt = now();
        db.prepare(
          'INSERT INTO device_pairing_challenges(id, owner_user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
        ).run(id, userId, hash(pairingToken), createdAt + challengeTtlMs, createdAt);
        db.prepare(
          'DELETE FROM device_pairing_challenges WHERE expires_at < ? OR consumed_at IS NOT NULL',
        ).run(createdAt - 24 * 60 * 60_000);
        return (
          send(res, 201, {
            challengeId: id,
            pairingToken,
            expiresAt: createdAt + challengeTtlMs,
            pairingPath: `/device-pair?challenge=${encodeURIComponent(pairingToken)}`,
            label: typeof input.label === 'string' ? input.label.slice(0, 60) : '',
          }),
          true
        );
      }

      if (req.method === 'POST' && url.pathname === '/api/devices/claim') {
        const input = await body(req, 4096);
        if (typeof input.pairingToken !== 'string' || !TOKEN.test(input.pairingToken))
          return (send(res, 400, { error: 'A valid pairing invitation is required.' }), true);
        const challenge = db
          .prepare(
            'SELECT * FROM device_pairing_challenges WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?',
          )
          .get(hash(input.pairingToken), now());
        if (!challenge)
          return (
            send(res, 410, { error: 'This pairing invitation expired or was already used.' }),
            true
          );
        const name = typeof input.name === 'string' ? input.name.trim().slice(0, 60) : '';
        const deviceType = DEVICE_TYPES.has(input.deviceType) ? input.deviceType : 'other';
        const capabilities = Array.isArray(input.capabilities)
          ? [
              ...new Set(
                input.capabilities.filter(
                  (v) => typeof v === 'string' && /^[a-z0-9-]{1,40}$/i.test(v),
                ),
              ),
            ].slice(0, 20)
          : [];
        if (!name) return (send(res, 400, { error: 'Give this device a name.' }), true);
        const existingCount = db
          .prepare('SELECT COUNT(*) AS count FROM registered_devices WHERE owner_user_id = ?')
          .get(challenge.owner_user_id).count;
        if (existingCount >= 50)
          return (
            send(res, 409, { error: 'This account has reached the 50-device registration limit.' }),
            true
          );
        const deviceId = token(18),
          deviceCredential = token(),
          createdAt = now();
        const transaction = db.prepare(
          'UPDATE device_pairing_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
        );
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = transaction.run(createdAt, challenge.id);
          if (Number(result.changes) !== 1)
            throw new Error('Pairing invitation was already claimed.');
          db.prepare(
            `INSERT INTO registered_devices(id, owner_user_id, name, device_type, capabilities_json, status, credential_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
          ).run(
            deviceId,
            challenge.owner_user_id,
            name,
            deviceType,
            JSON.stringify(capabilities),
            hash(deviceCredential),
            createdAt,
            createdAt,
          );
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return (
          send(res, 201, {
            deviceId,
            deviceCredential,
            status: 'pending',
            message: 'Device submitted for host approval. Keep this credential private.',
          }),
          true
        );
      }

      if (req.method === 'GET' && url.pathname === '/api/devices') {
        if (!userId) return (send(res, 401, { error: 'Sign in to manage devices.' }), true);
        const rows = db
          .prepare(
            'SELECT id, owner_user_id, name, device_type, capabilities_json, status, created_at, updated_at, last_seen_at FROM registered_devices WHERE owner_user_id = ? ORDER BY created_at DESC',
          )
          .all(userId);
        return (send(res, 200, { devices: rows.map(publicDevice) }), true);
      }

      if (req.method === 'GET' && url.pathname === '/api/devices/me') {
        const credential = bearer(req);
        if (!credential || !TOKEN.test(credential))
          return (send(res, 401, { error: 'A device credential is required.' }), true);
        const row = db
          .prepare(
            'SELECT id, owner_user_id, name, device_type, capabilities_json, status, created_at, updated_at, last_seen_at, credential_hash FROM registered_devices WHERE credential_hash = ?',
          )
          .get(hash(credential));
        if (!row || row.status !== 'approved')
          return (
            send(res, 403, { error: 'This device has not been approved or has been revoked.' }),
            true
          );
        db.prepare(
          'UPDATE registered_devices SET last_seen_at = ?, updated_at = ? WHERE id = ?',
        ).run(now(), now(), row.id);
        return (send(res, 200, { device: publicDevice({ ...row, last_seen_at: now() }) }), true);
      }

      const match = /^\/api\/devices\/([A-Za-z0-9_-]{16,64})$/.exec(url.pathname);
      if (match && ['PATCH', 'DELETE'].includes(req.method)) {
        if (!userId) return (send(res, 401, { error: 'Sign in to manage devices.' }), true);
        const current = findDevice.get(match[1], userId);
        if (!current) return (send(res, 404, { error: 'Device not found.' }), true);
        if (req.method === 'DELETE') {
          db.prepare(
            "UPDATE registered_devices SET status = 'revoked', credential_hash = ?, updated_at = ? WHERE id = ? AND owner_user_id = ?",
          ).run(token(), now(), match[1], userId);
          return (send(res, 200, { ok: true, status: 'revoked' }), true);
        }
        const input = await body(req, 4096);
        if (input.status !== undefined && !STATUSES.has(input.status))
          return (send(res, 400, { error: 'Invalid device status.' }), true);
        if (
          input.name !== undefined &&
          (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 60)
        )
          return (send(res, 400, { error: 'Device name must be 1–60 characters.' }), true);
        const name = input.name === undefined ? current.name : input.name.trim();
        const status = input.status === undefined ? current.status : input.status;
        db.prepare(
          "UPDATE registered_devices SET name = ?, status = ?, credential_hash = CASE WHEN ? = 'revoked' THEN ? ELSE credential_hash END, updated_at = ? WHERE id = ? AND owner_user_id = ?",
        ).run(name, status, status, token(), now(), match[1], userId);
        return (send(res, 200, { device: publicDevice(findDevice.get(match[1], userId)) }), true);
      }
      return (send(res, 404, { error: 'Device endpoint not found.' }), true);
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      return (
        send(res, status, {
          error: status === 500 ? 'Device registry request failed.' : error.message,
        }),
        true
      );
    }
  }
  return { handle, authenticateDevice, authenticateUser: verifyUser, close: () => db.close(), dbPath: path };
}
