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
import { randomUUID, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { createPrivatePublishService } from './bridge/private_publish_service.mjs';
import { createLocalDirector } from './bridge/local_director.mjs';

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
  return typeof v === 'string' && ID_RE.test(v) ? v : null;
}

function tenantClaimValue(payload, name) {
  const parts=(name || 'tenant_id').split('.');
  if (!parts.length || parts.some(k => !/^[A-Za-z0-9_]+$/.test(k) || ['__proto__','constructor','prototype'].includes(k))) return undefined;
  let v=payload;
  for (const k of parts) {
    if (!v || typeof v !== 'object' || !Object.hasOwn(v,k)) return undefined;
    v=v[k];
  }
  return v;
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
    // Exact verified IDs only. Never strip characters, truncate, or invent a default tenant.
    const owner_id = sanitizeId(payload.sub);
    const tenant_id = sanitizeId(tenantClaimValue(payload, config.tenantClaim));
    if (!owner_id || !tenant_id) throw new Error('Token owner or tenant ID invalid.');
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
    const tenant_id = sanitizeId(o.tenant_id);
    return owner_id && tenant_id ? { tenant_id, owner_id } : null;
  };
}

export function createBridgeGateway({ config = {}, fetchImpl = globalThis.fetch, now = Date.now, verifyToken = createTokenVerifier(config), publishService = null, directorService = null } = {}) {
  // Preview cookie is honoured ONLY when no verifier is configured — so a production
  // deploy (which always configures a verifier) can never fall back to the cookie.
  const previewResolver = createPreviewResolver(config, !!verifyToken);
  const upstream = (config.upstreamUrl || 'http://127.0.0.1:8791').replace(/\/$/, '');
  const rateBuckets = new Map();
  const mediaRateBuckets = new Map();
  const mediaTickets = new Map();
  const ticketTtl = 15 * 60 * 1000;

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
      const expected = config.publicOrigin || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
      if (origin !== expected) return sendJson(res, 403, { error: 'Cross-origin requests are not allowed.', requestId });
    }

    if (!verifyToken && !previewResolver) {
      return sendJson(res, 503, { error: 'Bridge authentication is not configured.', requestId });
    }

    let owner = await resolveOwner(req);
    const isMediaGet = req.method === 'GET' && path.startsWith('/api/bridge/media/');
    const isAssetGet = req.method === 'GET' && path.startsWith('/api/bridge/asset/');
    // Native Range requests cannot carry a bearer header from a <video> element. A short-lived
    // opaque capability is issued only after a verified owner proves a completed render.
    if (!owner && isMediaGet) {
      const ticket=mediaTickets.get(url.searchParams.get('ticket'));
      let name;
      try { name=decodeURIComponent(path.slice('/api/bridge/media/'.length)); } catch {}
      if(ticket && ticket.expires>now() && ticket.media===name) owner=ticket.owner;
    }
    if (!owner) return sendJson(res, 401, { error: 'A valid sign-in session is required.', requestId });

    const ownerKey = `${owner.tenant_id}/${owner.owner_id}`;
    const limitOk = (isMediaGet||isAssetGet) ? rateOkMedia(ownerKey) : rateOk(ownerKey);
    if (!limitOk) return sendJson(res, 429, { error: 'Request limit reached. Try again shortly.', requestId }, { 'retry-after': '60' });

    if (req.method === 'GET' && path === '/api/bridge/session') {
      if (!config.pluginApiKey) return sendJson(res,503,{error:'Bridge backend key is not configured.',requestId});
      const result=await forward('/tools/list_owner_assets',{principal:owner},requestId);
      if(result.status!==200 || !Array.isArray(result.json.assets)) return sendJson(res,503,{error:'Owner asset authorization unavailable.',requestId});
      return sendJson(res,200,{owner,authorized_assets:result.json.assets,truncated:!!result.json.truncated,private_upload_enabled:!!publishService && config.testMode!=='1',director_available:!!directorService,test_mode:config.testMode==='1'});
    }

    // ---- ranged media (GET) : proxy to upstream with Range forwarded, owner-scoped ----
    if (isMediaGet || isAssetGet) {
      let name;
      try { name = decodeURIComponent(path.slice(isAssetGet?'/api/bridge/asset/'.length:'/api/bridge/media/'.length)); } catch { return sendJson(res, 400, { error: 'Invalid media name.', requestId }); }
      if ((isAssetGet ? !ID_RE.test(name) : !MEDIA_RE.test(name)) || name.includes('..') || name.includes('/')) return sendJson(res, 403, { error: 'Invalid media name.', requestId });
      const headers = { authorization: `Bearer ${config.pluginApiKey}`, 'x-owner-tenant': owner.tenant_id, 'x-owner-id': owner.owner_id, connection: 'close' };
      if (req.headers.range) headers.range = req.headers.range;
      try {
        const up = await fetchImpl(`${upstream}/${isAssetGet?'assets':'media'}/${encodeURIComponent(name)}`, { headers });
        // pass through status (200/206/416/403/404) and the range headers
        const passHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy':'no-referrer' };
        for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
          const v = up.headers.get(h);
          if (v) passHeaders[h] = v;
        }
        res.writeHead(up.status, passHeaders);
        if (up.body) { await pipeline(Readable.fromWeb(up.body), res); } else res.end();
      } catch { if (!res.headersSent) sendJson(res, 502, { error: 'Media backend unreachable.', requestId }); else res.destroy(); }
      return;
    }

    if (req.method !== 'POST') return sendJson(res, 404, { error: 'Not found.', requestId });
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
      return sendJson(res, 415, { error: 'Content-Type must be application/json.', requestId });
    }
    if (!config.pluginApiKey) return sendJson(res, 503, { error: 'Bridge backend key is not configured.', requestId });

    let body;
    try { body = await readJson(req); } catch (e) { return sendJson(res, e.status || 400, { error: e.message, requestId }); }

    if (path === '/api/bridge/director') {
      if(!directorService)return sendJson(res,503,{error:'Local AI Director is not enabled.',requestId});
      const authz=await forward('/tools/list_owner_assets',{principal:owner},requestId);
      if(authz.status!==200||!Array.isArray(authz.json.assets))return sendJson(res,503,{error:'Owner asset authorization unavailable.',requestId});
      try{return sendJson(res,200,{shots:await directorService.propose(body?.brief,authz.json.assets),requiresApproval:true});}
      catch {return sendJson(res,422,{error:'Local Director proposal failed validation or model is unavailable.',requestId});}
    }

    if (path === '/api/bridge/media-ticket') {
      const id=body?.job_id;
      if(typeof id!=='string'||!ID_RE.test(id))return sendJson(res,400,{error:'Render job required.',requestId});
      const job=await forward('/tools/get_job_status',{job_id:id,principal:owner},requestId);
      const r=job.json?.result;
      if(job.status!==200||job.json?.status!=='succeeded'||job.json?.job_id!==id||r?.owner?.tenant_id!==owner.tenant_id||r?.owner?.owner_id!==owner.owner_id||typeof r?.media_name!=='string'||!MEDIA_RE.test(r.media_name)||r.media_name.includes('..'))return sendJson(res,403,{error:'Owned completed render required.',requestId});
      for(const [k,v] of mediaTickets)if(v.expires<=now())mediaTickets.delete(k);
      if(mediaTickets.size>=1000)return sendJson(res,429,{error:'Media ticket capacity reached.',requestId});
      const token=randomBytes(32).toString('base64url');
      mediaTickets.set(token,{owner,media:r.media_name,expires:now()+ticketTtl});
      return sendJson(res,200,{media_url:`/api/bridge/media/${encodeURIComponent(r.media_name)}?ticket=${token}`,expires_in_seconds:ticketTtl/1000});
    }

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
      if (publishService) {
        const jobId = body?.job_id;
        if (typeof jobId !== 'string' || !ID_RE.test(jobId)) return sendJson(res, 400, { error: 'Completed render job is required.', requestId });
        const upstreamJob = await forward('/tools/get_job_status', { job_id: jobId, principal: owner }, requestId);
        if (upstreamJob.status !== 200) return sendJson(res, upstreamJob.status, { error: 'Render is not authorized or available.', requestId });
        try { return sendJson(res, 200, await publishService.publish({ owner, body, job: upstreamJob.json })); }
        catch (e) { return sendJson(res, e.status || 503, { error: e.status ? e.message : 'Private upload unavailable.', requestId }); }
      }
      return sendJson(res, 503, { error: 'Real publishing is not enabled in this build.', requestId });
    }

    if (path === '/api/bridge/publish-status' && publishService && config.testMode !== '1') {
      try { return sendJson(res, 200, await publishService.status({owner,jobId:body?.job_id})); }
      catch(e) { return sendJson(res,e.status||503,{error:e.status?e.message:'Private upload unavailable.',requestId}); }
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
    pluginApiKey: process.env.MINU_BRIDGE_BEARER_KEY || process.env.PLUGIN_API_KEY,
    publicOrigin: process.env.BRIDGE_PUBLIC_ORIGIN,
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
    if (config.previewMode === '1' || config.sessionsJson || config.testMode === '1') {
      process.stderr.write('FATAL: MINU_YT_PREVIEW / SESSIONS_JSON (test sessions) must not be set in production. Refusing to start.\n');
      process.exit(1);
    }
    let origin, upstream;
    try { origin = new URL(config.publicOrigin); upstream = new URL(config.upstreamUrl); } catch {
      process.stderr.write('FATAL: production requires BRIDGE_PUBLIC_ORIGIN and an explicit BRIDGE_UPSTREAM_URL.\n'); process.exit(1);
    }
    if (!config.authJwksUrl.startsWith('https://') || origin.protocol !== 'https:' || config.publicOrigin !== origin.origin || upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1' || !upstream.port || upstream.pathname !== '/' || upstream.search || upstream.hash || upstream.username || upstream.password || config.host !== '127.0.0.1') {
      process.stderr.write('FATAL: production bridge must use an exact HTTPS public origin and explicit loopback upstream/listener.\n'); process.exit(1);
    }
    const k = config.pluginApiKey || '';
    if (k.length < 32 || new Set(k).size < 12 || /\s/.test(k) || !process.env.MINU_BRIDGE_BEARER_KEY) {
      process.stderr.write('FATAL: production requires a dedicated strong MINU_BRIDGE_BEARER_KEY.\n'); process.exit(1);
    }
  }
  // Fail closed everywhere: never serve with neither a verifier nor an explicit preview opt-in.
  if (!verifier && config.previewMode !== '1') {
    process.stderr.write('FATAL: no JWT verifier configured and preview mode not explicitly enabled. Refusing to start (fail closed).\n');
    process.exit(1);
  }

  let publishService = null;
  if (process.env.MINU_YT_ENABLE_REAL_PRIVATE_UPLOAD === '1') {
    if (!isProd || config.testMode === '1' || !verifier) { process.stderr.write('FATAL: private uploads require production JWT configuration and no test mode.\n'); process.exit(1); }
    try { publishService = await createPrivatePublishService({
      outputRoot: process.env.MINU_BRIDGE_OUTPUT_ROOT,
      receiptRoot: process.env.MINU_PUBLISH_RECEIPT_ROOT,
      bindingFile: process.env.MINU_PUBLISH_CHANNEL_BINDINGS_FILE,
      providerUrl: process.env.MINU_YT_PROVIDER_URL,
      providerKey: process.env.MINU_YT_PROVIDER_API_KEY,
    }); } catch { process.stderr.write('FATAL: private upload configuration invalid.\n'); process.exit(1); }
  }
  let directorService=null;
  if(process.env.MINU_DIRECTOR_ENABLE_LOCAL==='1'){
    if(!isProd||!verifier||config.testMode==='1'){process.stderr.write('FATAL: real local director requires verified production auth.\n');process.exit(1);}
    try{directorService=createLocalDirector({url:process.env.MINU_DIRECTOR_LOCAL_URL,key:process.env.MINU_DIRECTOR_LOCAL_API_KEY,model:process.env.MINU_DIRECTOR_MODEL_ID});}
    catch{process.stderr.write('FATAL: local director configuration invalid.\n');process.exit(1);}
  }
  const server = createBridgeGateway({ config, verifyToken: verifier, publishService, directorService });
  server.listen(config.port, config.host, () => {
    const mode = verifier ? 'production (JWT)' : 'PREVIEW (cookie, non-production only)';
    process.stdout.write(`minu-yt bridge gateway on ${config.host}:${config.port} — auth: ${mode}\n`);
  });
}
