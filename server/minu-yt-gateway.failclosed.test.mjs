// Offline startup fail-closed guards for the bridge gateway CLI bootstrap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const gw = path.join(path.dirname(fileURLToPath(import.meta.url)), 'minu-yt-gateway.mjs');
const base = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' };

function run(env) {
  return spawnSync(process.execPath, [gw], { env: { ...base, ...env }, encoding: 'utf8', timeout: 8000 });
}

test('production with incomplete JWT config fails closed (exit 1)', () => {
  const r = run({ NODE_ENV: 'production', BRIDGE_GW_PORT: '0' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /incomplete|requires AUTH_JWKS/i);
});

test('production with JWKS but test sessions set fails closed (exit 1)', () => {
  const r = run({
    NODE_ENV: 'production',
    AUTH_JWKS_URL: 'https://idp.example/.well-known/jwks.json',
    AUTH_ISSUER: 'https://idp.example/', AUTH_AUDIENCE: 'minu-bridge',
    MINU_YT_PREVIEW: '1', BRIDGE_GW_PORT: '0',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /test sessions|preview/i);
});

test('no verifier and no explicit preview fails closed (exit 1)', () => {
  const r = run({ BRIDGE_GW_PORT: '0' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /fail closed/i);
});

test('preview mode (non-production) is allowed to start', async () => {
  const child = spawn(process.execPath, [gw], {
    env: { ...base, MINU_YT_PREVIEW: '1', SESSIONS_JSON: '{}', BRIDGE_GW_HOST: '127.0.0.1', BRIDGE_GW_PORT: '18990' },
    encoding: 'utf8',
  });
  let out = '';
  const started = await new Promise((resolve) => {
    const to = setTimeout(() => resolve(false), 3000);
    child.stdout.on('data', (d) => { out += d; if (out.includes('auth: PREVIEW')) { clearTimeout(to); resolve(true); } });
    child.on('exit', () => { clearTimeout(to); resolve(false); });
  });
  child.kill('SIGKILL');
  assert.ok(started, `expected preview start, got stdout: ${out}`);
});
