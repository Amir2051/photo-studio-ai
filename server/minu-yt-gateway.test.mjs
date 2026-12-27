// Security tests for the Minu→bridge gateway. Mock upstream (no Python, no network).
// Run: node server/minu-yt-gateway.test.mjs
import assert from 'node:assert/strict';
import { createBridgeGateway } from './minu-yt-gateway.mjs';

let passed = 0; const checks = [];
function ok(name, cond) { checks.push([name, !!cond]); if (cond) passed++; }

function mockUpstream() {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const body = opts?.body ? JSON.parse(opts.body) : null;
    calls.push({ url, auth: opts?.headers?.authorization, body });
    if (url.endsWith('/tools/render_minu_project')) return resp(200, { job_id: 'job-1', status: 'queued', next: 'poll' });
    if (url.endsWith('/tools/get_job_status')) {
      if (body?.principal?.owner_id === 'owner-bob') return resp(403, { error: 'not your job' });
      return resp(200, { job_id: body.job_id, status: 'succeeded', result: { media_name: 'x.mp4', duration_s: 12 } });
    }
    return resp(404, { error: 'nope' });
  };
  return { calls, fetchImpl };
}
function resp(status, json) {
  const text = JSON.stringify(json);
  return { status, text: async () => text, arrayBuffer: async () => Buffer.from(''), body: null, headers: { get: () => null } };
}
async function listen(gw) { await new Promise((r) => gw.listen(0, '127.0.0.1', r)); return gw.address().port; }
async function call(port, path, { method = 'POST', headers = {}, body } = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, connection: 'close', ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const t = await res.text();
  return { status: res.status, json: t ? JSON.parse(t) : {}, raw: t };
}

const SESSIONS = JSON.stringify({ tokPrev: { tenant_id: 'tenant-demo', owner_id: 'owner-example-demo' }, tokBob: { tenant_id: 'tenant-demo', owner_id: 'owner-bob' } });

async function main() {
  // ---------- PREVIEW mode (no verifier) ----------
  {
    const { calls, fetchImpl } = mockUpstream();
    const gw = createBridgeGateway({ config: { previewMode: '1', testMode: '1', sessionsJson: SESSIONS, pluginApiKey: 'SECRET-KEY', upstreamUrl: 'http://up' }, fetchImpl });
    const port = await listen(gw);

    const noSess = await call(port, '/api/bridge/render', { body: { project: { foo: 1 } } });
    ok('preview: no cookie → 401', noSess.status === 401);

    const spoof = await call(port, '/api/bridge/render', { headers: { cookie: 'sid=tokPrev' }, body: { project: { owner: { tenant_id: 'EVIL', owner_id: 'EVIL' }, timeline: {} } } });
    ok('preview: render accepted with session', spoof.status === 200);
    const fwd = calls.find((c) => c.url.endsWith('/render_minu_project'));
    ok('render: owner overwritten from session (not client EVIL)', fwd && fwd.body.project.owner.owner_id === 'owner-example-demo' && fwd.body.project.owner.tenant_id === 'tenant-demo');
    ok('render: upstream got server-side bearer key', fwd && fwd.auth === 'Bearer SECRET-KEY');
    ok('render: response body never contains the key', !spoof.raw.includes('SECRET-KEY'));

    const pub = await call(port, '/api/bridge/publish', { headers: { cookie: 'sid=tokPrev' }, body: { media_name: 'x.mp4', visibility: 'public' } });
    ok('publish: mocked (published:false, test_mode:true)', pub.status === 200 && pub.json.published === false && pub.json.test_mode === true);

    const bobJob = await call(port, '/api/bridge/job', { headers: { cookie: 'sid=tokBob' }, body: { job_id: 'job-1' } });
    ok('job: cross-owner 403 passed through from upstream', bobJob.status === 403);

    gw.close();
  }

  // ---------- PRODUCTION mode (verifier configured) ----------
  {
    const { calls, fetchImpl } = mockUpstream();
    // stub verifier: only accepts the literal token "good", returns a sanitized owner
    const verifyToken = async (tok) => { if (tok !== 'good') throw new Error('bad'); return { tenant_id: 'tenant-prod', owner_id: 'user-42' }; };
    const gw = createBridgeGateway({ config: { testMode: '1', previewMode: '1', sessionsJson: SESSIONS, pluginApiKey: 'SECRET-KEY', upstreamUrl: 'http://up' }, fetchImpl, verifyToken });
    const port = await listen(gw);

    // preview cookie must be IGNORED because a verifier is configured (prod safety)
    const cookieOnly = await call(port, '/api/bridge/render', { headers: { cookie: 'sid=tokPrev' }, body: { project: { timeline: {} } } });
    ok('prod: preview cookie ignored when verifier present → 401', cookieOnly.status === 401);

    const badTok = await call(port, '/api/bridge/render', { headers: { authorization: 'Bearer nope' }, body: { project: { timeline: {} } } });
    ok('prod: invalid JWT → 401', badTok.status === 401);

    const goodTok = await call(port, '/api/bridge/render', { headers: { authorization: 'Bearer good' }, body: { project: { owner: { tenant_id: 'EVIL', owner_id: 'EVIL' }, timeline: {} } } });
    ok('prod: valid JWT → 200', goodTok.status === 200);
    const fwd = calls.find((c) => c.url.endsWith('/render_minu_project'));
    ok('prod: owner derived from token (user-42/tenant-prod)', fwd && fwd.body.project.owner.owner_id === 'user-42' && fwd.body.project.owner.tenant_id === 'tenant-prod');

    gw.close();
  }

  // ---------- UNCONFIGURED (no verifier, no preview) → 503 ----------
  {
    const { fetchImpl } = mockUpstream();
    const gw = createBridgeGateway({ config: { pluginApiKey: 'SECRET-KEY' }, fetchImpl });
    const port = await listen(gw);
    const r = await call(port, '/api/bridge/render', { body: { project: {} } });
    ok('unconfigured auth → 503', r.status === 503);
    gw.close();
  }

  console.log('\nMINU-YT GATEWAY SECURITY TESTS');
  for (const [name, good] of checks) console.log(`  ${good ? 'ok  ' : 'FAIL'}: ${name}`);
  console.log(`\n${passed}/${checks.length} passed`);
  console.log(`GATEWAY_SEC: ${passed === checks.length ? 'PASS' : 'FAIL'}`);
  process.exit(passed === checks.length ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
