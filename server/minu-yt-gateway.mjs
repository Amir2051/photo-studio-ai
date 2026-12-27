// Minu → YouTube AI Studio bridge gateway (Minu Node layer).
//
// The browser never holds PLUGIN_API_KEY. This server verifies the signed-in user,
// derives the owner {tenant_id, owner_id} from the verified token (NEVER from the client),
// and forwards to the headless plugin with the server-side bearer key. Per-owner scope,
// bounded jobs, rate limiting, ranged media (206/416), and mocked publish in preview.
//
// Auth model (mirrors server/ai-gateway.mjs):
//   • Production: Authorization: Bearer <JWT>, verified via jose against JWKS (issuer/audience).
//     owner_id = token.sub; tenant_id = a tenant claim. No cookie is ever trusted.
//   • Preview/test ONLY: when MINU_YT_PREVIEW=1 AND no JWKS verifier is configured, a dev
//     session cookie (SESSIONS_JSON map) may stand in for a verified user. If a verifier is
//     configured (i.e. production), the preview cookie is IGNORED — it can never reach prod.

import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const BODY_LIMIT = 512 * 1024;
const RATE_WINDOW_MS = 60000;
const DEFAULT_RATE_LIMIT = 30;
// Ranged media GETs are owner-scoped and already authorized upstream; a normal <video>
// element issues many byte-range requests during seek/playback, so they get their own
// generous per-owner budget instead of consuming the strict API (render/job) limit.
const MEDIA_RATE_LIMIT = 600;
const UPSTREAM_TIMEOUT_MS = 30000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MEDIA_RE = /^[A-Za-z0-9._-]{1,128}$/;

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > BODY_LIMIT) throw Object.assign(new Error('Request body is too large.'), { status: 413 });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw Object.assign(new Error('Request body is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 }); }
}

function sanitizeId(v) {
  const s = String(v ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return ID_RE.test(s) ? s : null;
}

function createTokenVerifier(config) {
  if (!config.authJwksUrl || !config.authIssuer || !config.authAudience) return null;
  let jwks;
  try {
    const url = new URL(config.authJwksUrl);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) return null;
    jwks = createRemoteJWKSet(url);
  } catch { return null; }
  return async (token) => {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: config.authIssuer, audience: config.authAudience, algorithms: ['RS256', 'ES256'],
    });
    if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('Token subject missing.');
    // tenant claim: configurable; falls back through common shapes, else "default"
    const tenantRaw =
      payload[config.tenantClaim || 'tenant_id'] ||
      payload.app_metadata?.tenant_id ||
      payload.app_metadata?.org ||
      'default';
    const owner_id = sanitizeId(payload.sub);
    const tenant_id = sanitizeId(tenantRaw) || 'default';
    if (!owner_id) throw new Error('Token subject is not a valid owner id.');
    return { tenant_id, owner_id };
  };
}

// Preview-only: cookie → owner. Active ONLY when MINU_YT_PREVIEW=1 and NO verifier is set.
function createPreviewResolver(config, hasVerifier) {
  if (config.previewMode !== '1' || hasVerifier) return null;
  let sessions = {};
  try { sessions = JSON.parse(config.sessionsJson || '{}'); } catch { sessions = {}; }
  return (req) => {
    const cookie = req.headers.cookie || '';
    const m = /(?:^|;\s*)sid=([A-Za-z0-9._-]+)/.exec(cookie);
    if (!m) return null;
    const o = sessions[m[1]];
    if (!o) return null;
    const owner_id = sanitizeId(o.owner_id);
    const tenant_id = sanitizeId(o.tenant_id) || 'default';
    return owner_id ? { tenant_id, owner_id } : null;
  };
}

export function createBridgeGateway({ config = {}, fetchImpl = globalThis.fetch, now = Date.now, verifyToken = createTokenVerifier(config) } = {}) {
  // Preview cookie is honoured ONLY when no verifier is configured — so a production
  // deploy (which always configures a verifier) can never fall back to the cookie.
  const previewResolver = createPreviewResolver(config, !!verifyToken);
  const upstream = (config.upstreamUrl || 'http://127.0.0.1:8791').replace(/\/$/, '');
  const rateBuckets = new Map();
  const mediaRateBuckets = new Map();

  async function resolveOwner(req) {
    const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(req.headers.authorization || '');
    if (match && verifyToken) {
      try { return await verifyToken(match[1]); } catch { return null; }
    }
    if (previewResolver) return previewResolver(req);
    return null;
  }

  function rateOkIn(buckets, key, limit) {
    const t = now();
    let b = buckets.get(key);
    if (!b || t - b.start >= RATE_WINDOW_MS) { b = { start: t, count: 0 }; buckets.set(key, b); }
    b.count += 1;
    return b.count <= limit;
  }
  // Strict budget for render/job/publish API calls.
  function rateOk(key) { return rateOkIn(rateBuckets, key, config.maxRequestsPerMinute || DEFAULT_RATE_LIMIT); }
  // Separate, generous budget for owner-scoped media streaming (byte-range GETs).
  function rateOkMedia(key) { return rateOkIn(mediaRateBuckets, key, config.maxMediaRequestsPerMinute || MEDIA_RATE_LIMIT); }

  async function forward(path, payload, requestId) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${upstream}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.pluginApiKey}`, connection: 'close' },
        body: JSON.stringify(payload), signal: ctrl.signal,
      });
      const text = await res.text();
      let json = {};
      try { json = text ? JSON.parse(text) : {}; } catch { json = { error: 'Upstream returned a non-JSON response.' }; }
      return { status: res.status, json };
    } catch (e) {
      return { status: 502, json: { error: 'The render backend could not be reached.', requestId } };
    } finally { clearTimeout(timer); }
  }

  return createServer(async (req, res) => {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId);

    if (req.method === 'GET' && req.url === '/health') return sendJson(res, 200, { status: 'ok', service: 'minu-yt-bridge-gateway' });

    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;

    // same-origin guard
    const origin = req.headers.origin;
    if (origin) {
      const expected = `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
      if (origin !== expected) return sendJson(res, 403, { error: 'Cross-origin requests are not allowed.', requestId });
    }

    if (!verifyToken && !previewResolver) {
      return sendJson(res, 503, { error: 'Bridge authentication is not configured.', requestId });
    }

    const owner = await resolveOwner(req);
    if (!owner) return sendJson(res, 401, { error: 'A valid sign-in session is required.', requestId });

    const ownerKey = `${owner.tenant_id}/${owner.owner_id}`;
    const isMediaGet = req.method === 'GET' && path.startsWith('/api/bridge/media/');
    const limitOk = isMediaGet ? rateOkMedia(ownerKey) : rateOk(ownerKey);
    if (!limitOk) return sendJson(res, 429, { error: 'Request limit reached. Try again shortly.', requestId }, { 'retry-after': '60' });

    // ---- ranged media (GET) : proxy to upstream with Range forwarded, owner-scoped ----
    if (isMediaGet) {
      const name = decodeURIComponent(path.slice('/api/bridge/media/'.length));
      if (!MEDIA_RE.test(name) || name.includes('..') || name.includes('/')) return sendJson(res, 403, { error: 'Invalid media name.', requestId });
      const headers = { authorization: `Bearer ${config.pluginApiKey}`, 'x-owner-tenant': owner.tenant_id, 'x-owner-id': owner.owner_id, connection: 'close' };
      if (req.headers.range) headers.range = req.headers.range;
      try {
        const up = await fetchImpl(`${upstream}/media/${encodeURIComponent(name)}`, { headers });
        // pass through status (200/206/416/403/404) and the range headers
        const passHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
        for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
          const v = up.headers.get(h);
          if (v) passHeaders[h] = v;
        }
        res.writeHead(up.status, passHeaders);
        if (up.body) { const buf = Buffer.from(await up.arrayBuffer()); res.end(buf); } else res.end();
      } catch { sendJson(res, 502, { error: 'Media backend unreachable.', requestId }); }
      return;
    }

    if (req.method !== 'POST') return sendJson(res, 404, { error: 'Not found.', requestId });
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
      return sendJson(res, 415, { error: 'Content-Type must be application/json.', requestId });
    }
    if (!config.pluginApiKey) return sendJson(res, 503, { error: 'Bridge backend key is not configured.', requestId });

    let body;
    try { body = await readJson(req); } catch (e) { return sendJson(res, e.status || 400, { error: e.message, requestId }); }

    // ---- render : owner is OVERWRITTEN from the verified session, never trusted from client ----
    if (path === '/api/bridge/render') {
      const project = body?.project;
      if (!project || typeof project !== 'object') return sendJson(res, 400, { error: 'A project document is required.', requestId });
      project.owner = { tenant_id: owner.tenant_id, owner_id: owner.owner_id };
      const { status, json } = await forward('/tools/render_minu_project', { project, principal: owner }, requestId);
      return sendJson(res, status, json);
    }

    // ---- job status : owner-scoped at upstream (404 unknown job, 403 cross-owner) ----
    if (path === '/api/bridge/job') {
      const jobId = body?.job_id;
      if (typeof jobId !== 'string' || !jobId) return sendJson(res, 400, { error: 'job_id is required.', requestId });
      const { status, json } = await forward('/tools/get_job_status', { job_id: jobId, principal: owner }, requestId);
      return sendJson(res, status, json);
    }

    // ---- publish : ALWAYS mocked in preview/test mode; never a real post ----
    if (path === '/api/bridge/publish') {
      if (config.testMode === '1') {
        return sendJson(res, 200, {
          published: false, test_mode: true,
          mock_receipt: { id: `mock-${randomUUID()}`, owner: ownerKey, visibility: body?.visibility || 'private', media_name: body?.media_name || null, at: new Date().toISOString() },
          message: 'Publishing is disabled in preview/test mode. This is a mock receipt.',
        });
      }
      return sendJson(res, 503, { error: 'Real publishing is not enabled in this build.', requestId });
    }

    return sendJson(res, 404, { error: 'Not found.', requestId });
  });
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const config = {
    host: process.env.BRIDGE_GW_HOST || '127.0.0.1',
    port: Number(process.env.BRIDGE_GW_PORT || 18899),
    authJwksUrl: process.env.AUTH_JWKS_URL,
    authIssuer: process.env.AUTH_ISSUER,
    authAudience: process.env.AUTH_AUDIENCE,
    tenantClaim: process.env.AUTH_TENANT_CLAIM,
    upstreamUrl: process.env.BRIDGE_UPSTREAM_URL,
    pluginApiKey: process.env.PLUGIN_API_KEY,
    testMode: process.env.MINU_YT_TEST_MODE,
    previewMode: process.env.MINU_YT_PREVIEW,
    sessionsJson: process.env.SESSIONS_JSON,
  };
  const verifier = createTokenVerifier(config);
  const isProd = process.env.NODE_ENV === 'production' || process.env.MINU_YT_ENV === 'production';

  // Fail closed: production MUST have a complete JWT verifier and MUST NOT allow test sessions.
  if (isProd) {
    if (!verifier) {
      process.stderr.write('FATAL: production requires AUTH_JWKS_URL, AUTH_ISSUER and AUTH_AUDIENCE — JWT config is incomplete. Refusing to start.\n');
      process.exit(1);
    }
    if (config.previewMode === '1' || config.sessionsJson) {
      process.stderr.write('FATAL: MINU_YT_PREVIEW / SESSIONS_JSON (test sessions) must not be set in production. Refusing to start.\n');
      process.exit(1);
    }
  }
  // Fail closed everywhere: never serve with neither a verifier nor an explicit preview opt-in.
  if (!verifier && config.previewMode !== '1') {
    process.stderr.write('FATAL: no JWT verifier configured and preview mode not explicitly enabled. Refusing to start (fail closed).\n');
    process.exit(1);
  }

  const server = createBridgeGateway({ config, verifyToken: verifier });
  server.listen(config.port, config.host, () => {
    const mode = verifier ? 'production (JWT)' : 'PREVIEW (cookie, non-production only)';
    process.stdout.write(`minu-yt bridge gateway on ${config.host}:${config.port} — auth: ${mode}\n`);
  });
}
