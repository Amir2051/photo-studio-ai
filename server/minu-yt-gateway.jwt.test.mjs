// Real-JWT fail-closed test: exercises the gateway's ACTUAL jose verifier (createTokenVerifier)
// against a locally-served JWKS — NOT an injected mock. Proves production auth fails closed and
// the preview cookie cannot bypass a configured verifier. Upstream is mocked (no real backend).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { createBridgeGateway } from './minu-yt-gateway.mjs';

const results = []; const ok = (n, c) => results.push([n, !!c]);

async function main() {
  // 1) real RSA keypair + a JWKS endpoint the gateway's createRemoteJWKSet will fetch
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey); jwk.kid = 'test-key-1'; jwk.alg = 'RS256'; jwk.use = 'sig';
  const jwksServer = createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ keys: [jwk] })); });
  await new Promise((r) => jwksServer.listen(0, '127.0.0.1', r));
  const jwksPort = jwksServer.address().port;

  const ISSUER = 'https://auth.safenestt.test/';
  const AUD = 'minu-studio';
  const sign = (claims, opts = {}) => new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
    .setIssuer(ISSUER).setAudience(AUD).setIssuedAt().setExpirationTime(opts.exp ?? '5m')
    .sign(privateKey);

  // mock upstream so a verified request returns 200
  const fetchImpl = async (url) => ({ status: 200, text: async () => JSON.stringify({ job_id: 'j1', status: 'queued' }), arrayBuffer: async () => Buffer.from(''), body: null, headers: { get: () => null } });

  // Gateway built with a REAL verifier (config has jwks/issuer/aud → createTokenVerifier runs).
  const gw = createBridgeGateway({
    config: {
      authJwksUrl: `http://127.0.0.1:${jwksPort}/jwks.json`, authIssuer: ISSUER, authAudience: AUD,
      tenantClaim: 'tenant_id', testMode: '1', previewMode: '1',
      sessionsJson: JSON.stringify({ tokPrev: { tenant_id: 'tenant-demo', owner_id: 'owner-example-demo' } }),
      pluginApiKey: 'SECRET-KEY', upstreamUrl: 'http://up',
    },
    fetchImpl,
  });
  await new Promise((r) => gw.listen(0, '127.0.0.1', r));
  const port = gw.address().port;
  const call = async (headers, project = { timeline: {} }) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/bridge/render`, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', ...headers }, body: JSON.stringify({ project }) });
    return { status: res.status, json: JSON.parse(await res.text() || '{}') };
  };

  // valid signed JWT → 200, owner derived from verified claims
  const good = await sign({ sub: 'user-42', tenant_id: 'tenant-prod' });
  const r1 = await call({ authorization: `Bearer ${good}` });
  ok('valid signed JWT verified by real jose → 200', r1.status === 200);

  const invalidOwner = await sign({ sub: 'user!42', tenant_id: 'tenant-prod' });
  ok('claim IDs with forbidden characters are rejected, not normalized → 401', (await call({ authorization: `Bearer ${invalidOwner}` })).status === 401);
  const missingTenant = await sign({ sub: 'user-42' });
  ok('missing tenant claim is rejected, not defaulted → 401', (await call({ authorization: `Bearer ${missingTenant}` })).status === 401);

  // expired JWT → 401 (fail closed)
  const expired = await sign({ sub: 'user-42', tenant_id: 'tenant-prod' }, { exp: Math.floor(Date.now() / 1000) - 10 });
  ok('expired JWT → 401', (await call({ authorization: `Bearer ${expired}` })).status === 401);

  // wrong audience → 401
  const wrongAud = await new SignJWT({ sub: 'user-42' }).setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' }).setIssuer(ISSUER).setAudience('someone-else').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  ok('wrong-audience JWT → 401', (await call({ authorization: `Bearer ${wrongAud}` })).status === 401);

  // token signed by a DIFFERENT key (forged) → 401
  const other = await generateKeyPair('RS256');
  const forged = await new SignJWT({ sub: 'user-42' }).setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' }).setIssuer(ISSUER).setAudience(AUD).setIssuedAt().setExpirationTime('5m').sign(other.privateKey);
  ok('forged JWT (wrong key) → 401', (await call({ authorization: `Bearer ${forged}` })).status === 401);

  // garbage bearer → 401
  ok('garbage bearer → 401', (await call({ authorization: 'Bearer not.a.jwt' })).status === 401);

  // CRITICAL: preview cookie must NOT bypass a configured verifier (fail closed)
  ok('preview cookie under configured JWT → 401 (no bypass)', (await call({ cookie: 'sid=tokPrev' })).status === 401);

  // no auth at all → 401
  ok('no auth → 401', (await call({})).status === 401);

  gw.close(); jwksServer.close();
  console.log('\nREAL-JWT FAIL-CLOSED TESTS');
  let pass = 0; for (const [n, g] of results) { console.log(`  ${g ? 'ok  ' : 'FAIL'}: ${n}`); if (g) pass++; }
  console.log(`\n${pass}/${results.length} passed`);
  console.log(`JWT_FAILCLOSED: ${pass === results.length ? 'PASS' : 'FAIL'}`);
  process.exit(pass === results.length ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
