import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, chmod, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '0.1.0';
const HOST = '127.0.0.1';
const PORT = 43820;
const PIN_TTL_MS = 5 * 60_000;
const MAX_BODY_BYTES = 8 * 1024;
const ALLOWED_ORIGINS = new Set([
  'https://studio.safenestt.com',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  ...(process.env.MINU_CAMERA_COMPANION_ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean),
]);
const CONFIG_ROOT = process.env.MINU_CAMERA_COMPANION_CONFIG
  || (process.platform === 'win32'
    ? path.join(process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming'), 'Minu', 'CameraCompanion')
    : path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'minu-camera-companion'));
const CREDENTIALS_PATH = path.join(CONFIG_ROOT, 'credentials.json');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const json = (res, status, payload, origin = '') => {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'vary': 'Origin',
  };
  if (origin) headers['access-control-allow-origin'] = origin;
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
};
const constantTimeEqual = (left, right) => {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
};

async function readBody(req) {
  const declaredLength = Number(req.headers['content-length'] || 0);
  if (declaredLength > MAX_BODY_BYTES) throw Object.assign(new Error('Request body is too large.'), { status: 413 });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Request body is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Request body must be JSON.'), { status: 400 });
  }
}

async function loadCredentials() {
  await mkdir(CONFIG_ROOT, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(CONFIG_ROOT, 0o700);
  try {
    const saved = JSON.parse(await readFile(CREDENTIALS_PATH, 'utf8'));
    return { tokens: Array.isArray(saved.tokens) ? saved.tokens.filter((token) => typeof token.hash === 'string') : [] };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { tokens: [] };
  }
}

async function saveCredentials(credentials) {
  await mkdir(CONFIG_ROOT, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(CONFIG_ROOT, 0o700);
  const temporaryPath = CREDENTIALS_PATH + '.' + process.pid + '.tmp';
  await writeFile(temporaryPath, JSON.stringify(credentials, null, 2), { mode: 0o600 });
  if (process.platform !== 'win32') await chmod(temporaryPath, 0o600);
  await rename(temporaryPath, CREDENTIALS_PATH);
}

function makeSimulatorAdapter() {
  const values = new Map();
  return {
    id: 'simulator',
    name: 'Studio camera simulator',
    async listDevices() {
      if (!process.argv.includes('--simulator')) return [];
      return [{
        id: 'sim-camera-1',
        adapterId: this.id,
        label: 'Simulated PTZ camera',
        model: 'Minu Synthetic Camera',
        connected: true,
        transport: 'simulated',
        capabilities: {
          zoom: { kind: 'range', min: 1, max: 8, step: 0.1, value: values.get('zoom') ?? 1 },
          pan: { kind: 'range', min: -170, max: 170, step: 1, value: values.get('pan') ?? 0 },
          tilt: { kind: 'range', min: -30, max: 90, step: 1, value: values.get('tilt') ?? 0 },
          focusMode: { kind: 'choice', choices: ['auto', 'manual', 'continuous'], value: values.get('focusMode') ?? 'auto' },
          focusDistance: { kind: 'range', min: 0, max: 1, step: 0.01, value: values.get('focusDistance') ?? 0.5 },
          exposureCompensation: { kind: 'range', min: -3, max: 3, step: 0.1, value: values.get('exposureCompensation') ?? 0 },
          iso: { kind: 'range', min: 100, max: 12800, step: 100, value: values.get('iso') ?? 400 },
          whiteBalanceTemperature: { kind: 'range', min: 2000, max: 9000, step: 100, value: values.get('whiteBalanceTemperature') ?? 5600 },
        },
      }];
    },
    async setControls(deviceId, controls) {
      if (deviceId !== 'sim-camera-1') throw Object.assign(new Error('Camera is not connected.'), { status: 404 });
      const devices = await this.listDevices();
      const capabilities = devices[0]?.capabilities || {};
      for (const [key, value] of Object.entries(controls)) {
        const capability = capabilities[key];
        if (!capability) throw Object.assign(new Error('That control is not available.'), { status: 422 });
        if (capability.choices) {
          if (!capability.choices.includes(value)) throw Object.assign(new Error('That control value is not supported.'), { status: 422 });
        } else if (typeof value !== 'number' || !Number.isFinite(value) || value < capability.min || value > capability.max) {
          throw Object.assign(new Error('That control value is outside the supported range.'), { status: 422 });
        }
        values.set(key, value);
      }
      return (await this.listDevices())[0];
    },
  };
}

export function createCameraCompanion({ adapterRegistry = [makeSimulatorAdapter()], port = PORT, host = HOST } = {}) {
  const pairingCode = randomBytes(6).toString('hex').toUpperCase();
  let activePort = port;
  let pairingExpiresAt = Date.now() + PIN_TTL_MS;
  let failedPairAttempts = 0;
  let lockedUntil = 0;
  let credentialsPromise = loadCredentials();
  const devices = async () => (await Promise.all(adapterRegistry.map((adapter) => adapter.listDevices()))).flat();

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    const requestHost = String(req.headers.host || '').toLowerCase();
    const allowedHost = new Set([HOST + ':' + activePort, 'localhost:' + activePort]);
    if (!allowedHost.has(requestHost)) return json(res, 421, { error: 'Use the local companion address.' });
    if (!origin || !ALLOWED_ORIGINS.has(origin)) return json(res, 403, { error: 'Studio origin is not allowed.' });

    const corsHeaders = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-private-network': 'true',
      'access-control-max-age': '600',
      'vary': 'Origin',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      return res.end();
    }
    for (const [name, value] of Object.entries(corsHeaders)) {
      if (name !== 'access-control-allow-methods' && name !== 'access-control-allow-headers' && name !== 'access-control-max-age') res.setHeader(name, value);
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    try {
      if (req.method === 'GET' && url.pathname === '/v1/status') {
        return json(res, 200, {
          service: 'minu-camera-companion',
          version: VERSION,
          paired: (await credentialsPromise).tokens.length > 0,
          simulator: process.argv.includes('--simulator'),
        }, origin);
      }
      if (req.method === 'POST' && url.pathname === '/v1/pair') {
        if (Date.now() < lockedUntil) return json(res, 429, { error: 'Pairing is temporarily locked. Try again after one minute.' }, origin);
        if (Date.now() >= pairingExpiresAt) return json(res, 410, { error: 'Pairing code expired. Restart the companion to issue a new one.' }, origin);
        const input = await readBody(req);
        if (!input || typeof input.code !== 'string' || !constantTimeEqual(input.code.replaceAll('-', '').toUpperCase(), pairingCode)) {
          failedPairAttempts += 1;
          if (failedPairAttempts >= 5) lockedUntil = Date.now() + 60_000;
          return json(res, 401, { error: 'Pairing code is incorrect.' }, origin);
        }
        pairingExpiresAt = 0;
        const token = randomBytes(32).toString('base64url');
        const credentials = await credentialsPromise;
        credentials.tokens.push({ hash: sha256(token), createdAt: new Date().toISOString() });
        await saveCredentials(credentials);
        credentialsPromise = Promise.resolve(credentials);
        return json(res, 201, { token, paired: true }, origin);
      }
      const authorization = /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(String(req.headers.authorization || ''));
      const bearer = authorization?.[1] || '';
      const credentials = await credentialsPromise;
      const tokenRecord = bearer && credentials.tokens.find((candidate) => constantTimeEqual(candidate.hash, sha256(bearer)));
      if (!tokenRecord) return json(res, 401, { error: 'Pair this Studio browser with the local companion first.' }, origin);

      if (req.method === 'GET' && url.pathname === '/v1/devices') {
        return json(res, 200, { devices: await devices(), adapters: adapterRegistry.map(({ id, name }) => ({ id, name })) }, origin);
      }
      const previewStartMatch = /^\/v1\/devices\/([A-Za-z0-9._-]{1,96})\/preview$/.exec(url.pathname);
      if (req.method === 'POST' && previewStartMatch) {
        const device = (await devices()).find((entry) => entry.id === previewStartMatch[1]);
        if (!device?.connected) return json(res, 404, { error: 'Camera is not connected.' }, origin);
        const adapter = adapterRegistry.find((entry) => entry.id === device.adapterId);
        if (!adapter?.startPreview) return json(res, 501, { error: 'This camera adapter does not support preview yet.' }, origin);
        const session = await adapter.startPreview(device.id);
        const previewUrl = typeof session?.url === 'string' ? new URL(session.url, 'http://127.0.0.1') : null;
        if (!session || typeof session.id !== 'string' || !['webrtc', 'mjpeg', 'hls'].includes(session.transport) || !previewUrl || previewUrl.origin !== 'http://127.0.0.1' || !session.url.startsWith('/')) {
          return json(res, 502, { error: 'The camera adapter returned an invalid preview session.' }, origin);
        }
        return json(res, 201, { session }, origin);
      }
      const previewStopMatch = /^\/v1\/devices\/([A-Za-z0-9._-]{1,96})\/preview\/([A-Za-z0-9._-]{1,96})$/.exec(url.pathname);
      if (req.method === 'DELETE' && previewStopMatch) {
        const previewDevice = (await devices()).find((device) => device.id === previewStopMatch[1]);
        const adapter = adapterRegistry.find((entry) => entry.id === previewDevice?.adapterId);
        if (!adapter?.stopPreview) return json(res, 501, { error: 'This camera adapter does not support preview sessions yet.' }, origin);
        await adapter.stopPreview(previewStopMatch[1], previewStopMatch[2]);
        return json(res, 200, { stopped: true }, origin);
      }
      const controlsMatch = /^\/v1\/devices\/([A-Za-z0-9._-]{1,96})\/controls$/.exec(url.pathname);
      if (req.method === 'POST' && controlsMatch) {
        const input = await readBody(req);
        if (!input || !input.controls || typeof input.controls !== 'object' || Array.isArray(input.controls) || !Object.keys(input.controls).length || Object.keys(input.controls).length > 16) {
          return json(res, 400, { error: 'Provide one or more camera controls.' }, origin);
        }
        const device = (await devices()).find((entry) => entry.id === controlsMatch[1]);
        if (!device?.connected) return json(res, 404, { error: 'Camera is not connected.' }, origin);
        const normalizedControls = {};
        for (const [key, value] of Object.entries(input.controls)) {
          const capability = device.capabilities?.[key];
          if (!capability) return json(res, 422, { error: 'That control is not available for this camera.' }, origin);
          if (capability.kind === 'choice' || Array.isArray(capability.choices)) {
            if (typeof value !== 'string' || !capability.choices?.includes(value)) return json(res, 422, { error: 'That control value is not supported.' }, origin);
          } else if (capability.kind === 'range' || Number.isFinite(capability.min) && Number.isFinite(capability.max)) {
            if (typeof value !== 'number' || !Number.isFinite(value) || value < capability.min || value > capability.max) return json(res, 422, { error: 'That control value is outside the supported range.' }, origin);
          } else return json(res, 422, { error: 'The camera reported an unsupported control.' }, origin);
          normalizedControls[key] = value;
        }
        const adapter = adapterRegistry.find((entry) => entry.id === device.adapterId);
        if (!adapter?.setControls) return json(res, 501, { error: 'This camera adapter does not support controls yet.' }, origin);
        return json(res, 200, { device: await adapter.setControls(device.id, normalizedControls) }, origin);
      }
      if (req.method === 'DELETE' && url.pathname === '/v1/pairing') {
        credentials.tokens = credentials.tokens.filter((candidate) => candidate.hash !== tokenRecord.hash);
        await saveCredentials(credentials);
        credentialsPromise = Promise.resolve(credentials);
        return json(res, 200, { paired: false }, origin);
      }
      return json(res, 404, { error: 'Not found.' }, origin);
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      return json(res, status, { error: status === 500 ? 'Companion request failed.' : error.message }, origin);
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 5_000;

  return {
    server,
    pairingCode,
    async listen() {
      await credentialsPromise;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { activePort = server.address().port; server.removeListener('error', reject); resolve(); });
      });
    },
    async close() {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
    get address() { return { host, port: activePort }; },
  };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const modulePath = fileURLToPath(import.meta.url);
const isWindows = process.platform === 'win32';
const isDirectRun = invokedPath && (isWindows
  ? modulePath.toLowerCase() === invokedPath.toLowerCase()
  : modulePath === invokedPath);

if (isDirectRun) {
  const companion = createCameraCompanion();
  await companion.listen();
  console.log('Minu Camera Companion ' + VERSION + ' listening only on ' + HOST + ':' + PORT);
  console.log('One-time Studio pairing code: ' + companion.pairingCode.match(/.{1,4}/g).join('-'));
  console.log('Pair at https://studio.safenestt.com. This code expires in five minutes.');
  if (process.argv.includes('--simulator')) console.log('Simulator enabled: one synthetic PTZ camera will appear after pairing.');
  const stop = () => companion.close().finally(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
