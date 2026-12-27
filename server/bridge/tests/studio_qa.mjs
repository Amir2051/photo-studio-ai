// Assembled-app browser QA (Radeon localhost). Serves the REAL braincut build + /bridge-preview
// (UnifiedStudio) → my Minu gateway (preview) → bridge_endpoint (127.0.0.1, durable SQLite
// ownership + ranged media). This driver OWNS bridge_endpoint as a child so it can perform a real
// daemon restart. Covers: scripted 3-clip trimming through the real store, AI Director approval
// flow, render/poll/seek/ranged playback, save+reopen draft across reload, responsive layouts,
// daemon-restart persistence, and two-owner isolation. Publishing stays mocked.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import puppeteer from 'puppeteer-core';
import { createBridgeGateway } from './studio-qa/minu-yt-gateway.mjs';

const ROOT = '/home/USER/minu-yt-bridge';
const BUILD = join(ROOT, 'studio-qa/build'), EV = join(ROOT, 'studio-qa/evidence');
if (!existsSync(EV)) mkdirSync(EV, { recursive: true });
const VENV = '/home/USER/youtube-ai-mcp-plugin/.venv/bin/python';
const GW_PORT = 18899, PREVIEW_PORT = 8970, UPSTREAM = 'http://127.0.0.1:8792';
const SESSIONS = { tokA: { tenant_id: 'tenant-demo', owner_id: 'owner-example-demo' }, tokB: { tenant_id: 'tenant-demo', owner_id: 'owner-bob' } };
const CHROME = ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const ORIGIN = `http://127.0.0.1:${PREVIEW_PORT}`;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.map': 'application/json' };

const result = { steps: [], http: [], consoleErrors: [], ownerB: {}, restart: {}, trim: {} };
const step = (n, ok, x) => { result.steps.push({ name: n, ok: !!ok, ...(x || {}) }); console.log(`  ${ok ? 'ok  ' : 'FAIL'}: ${n}${x ? ' ' + JSON.stringify(x) : ''}`); };

// ---- bridge_endpoint child (owned so we can restart it for the persistence test) ----
let bridgeProc = null;
function startBridge() {
  return new Promise((resolve, reject) => {
    bridgeProc = spawn(VENV, [join(ROOT, 'gateway/bridge_endpoint.py')], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let done = false;
    const to = setTimeout(() => { if (!done) { done = true; reject(new Error('bridge start timeout')); } }, 12000);
    bridgeProc.stdout.on('data', (d) => { if (String(d).includes('BRIDGE_ENDPOINT_LISTENING') && !done) { done = true; clearTimeout(to); resolve(); } });
    bridgeProc.on('exit', () => { if (!done) { done = true; clearTimeout(to); reject(new Error('bridge exited early')); } });
  });
}
async function stopBridge() { if (bridgeProc) { bridgeProc.kill('SIGKILL'); await new Promise((r) => setTimeout(r, 1000)); bridgeProc = null; } }

await startBridge();

const gateway = createBridgeGateway({ config: { previewMode: '1', testMode: '1', sessionsJson: JSON.stringify(SESSIONS), pluginApiKey: 'SECRET-KEY', upstreamUrl: UPSTREAM } });
await new Promise((r) => gateway.listen(GW_PORT, '127.0.0.1', r));

const preview = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname.startsWith('/api/bridge/')) {
    const headers = { 'content-type': req.headers['content-type'] || 'application/json' };
    if (req.headers.cookie) headers.cookie = req.headers.cookie;
    if (req.headers.range) headers.range = req.headers.range;
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    try {
      const up = await fetch(`http://127.0.0.1:${GW_PORT}${url.pathname}`, { method: req.method, headers, body });
      const h = {}; for (const k of ['content-type', 'content-range', 'accept-ranges', 'content-length']) { const v = up.headers.get(k); if (v) h[k] = v; }
      res.writeHead(up.status, h); res.end(Buffer.from(await up.arrayBuffer()));
    } catch (e) { res.writeHead(502); res.end(JSON.stringify({ error: String(e) })); }
    return;
  }
  if (url.pathname.endsWith('/service-worker.js')) { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); res.end("self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil((async()=>{try{await self.registration.unregister();const k=await caches.keys();await Promise.all(k.map(c=>caches.delete(c)));}catch(_){}})()));"); return; }
  const raw = url.pathname.startsWith('/video-studio') ? (url.pathname.slice('/video-studio'.length) || '/') : url.pathname;
  let p = normalize(raw).replace(/^(\.\.[/\\])+/, '');
  let file = join(BUILD, p);
  if (!existsSync(file) || p === '/' || !extname(file)) file = join(BUILD, 'index.html');
  try { res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(readFileSync(file)); }
  catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => preview.listen(PREVIEW_PORT, '127.0.0.1', r));
console.log(`preview ${PREVIEW_PORT}, gateway ${GW_PORT}, chrome ${CHROME}`);

let browser, page;
const goTimeline = async () => page.$$eval('.nav-item', (b) => b.find((x) => x.textContent.includes('Timeline'))?.click());
const clickBtn = async (label) => page.$$eval('button', (b, l) => b.find((x) => x.textContent.trim() === l)?.click(), label);

try {
  browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'] });
  page = await browser.newPage();
  try { await page.setBypassServiceWorker(true); } catch { /* older puppeteer */ }
  await page.setViewport({ width: 1280, height: 900 });
  page.on('console', (m) => { if (m.type() === 'error') result.consoleErrors.push(m.text()); });
  page.on('response', (r) => { const u = r.url(); if (u.includes('/api/bridge/')) result.http.push({ url: u.replace(/^http:\/\/127.0.0.1:\d+/, ''), method: r.request().method(), status: r.status(), range: r.request().headers().range || null }); });

  await page.setCookie({ name: 'sid', value: 'tokA', domain: '127.0.0.1', path: '/' });
  const nav = await page.goto(`${ORIGIN}/video-studio/bridge-preview`, { waitUntil: 'networkidle2', timeout: 30000 });
  step('load /bridge-preview', nav && nav.status() === 200, { status: nav && nav.status() });
  await page.waitForSelector('.unified-studio', { timeout: 15000 });
  await page.waitForFunction(() => window.__minuTest && window.__minuTest.clipCount() > 0, { timeout: 10000 });
  step('unified studio shell rendered (single nav)', await page.$('.nav') !== null);
  await page.screenshot({ path: join(EV, 'A-01-director-desktop.png') });

  // ---- scripted three-clip trimming through braincut's REAL store, verified via adapter export ----
  const trim = await page.evaluate(() => {
    const t = window.__minuTest;
    const before = t.clipCount();
    const hits = [t.trimClip('c1', 1, 4), t.trimClip('c2', 2, 3), t.trimClip('m1', 2, 8)];
    const exp = t.exportNow();
    const by = (id) => exp && exp.doc ? exp.doc.timeline.tracks.flatMap((tr) => tr.clips).find((c) => c.clip_id === id) : null;
    return { before, hits, ok: !!(exp && exp.ok), c1: by('c1'), c2: by('c2'), m1: by('m1') };
  });
  result.trim = trim;
  step('scripted 3-clip trim propagates store→adapter', trim.hits.every(Boolean) && trim.ok
    && trim.c1 && trim.c1.trim_in_s === 1 && trim.c1.trim_out_s === 5
    && trim.c2 && trim.c2.trim_in_s === 2 && trim.c2.trim_out_s === 5
    && trim.m1 && trim.m1.trim_in_s === 2 && trim.m1.trim_out_s === 10,
    { c1: trim.c1 && [trim.c1.trim_in_s, trim.c1.trim_out_s], c2: trim.c2 && [trim.c2.trim_in_s, trim.c2.trim_out_s], m1: trim.m1 && [trim.m1.trim_in_s, trim.m1.trim_out_s] });

  // ---- AI Director approval-gated proposal ----
  await page.$$eval('.nav-item', (b) => b.find((x) => x.textContent.includes('AI Director'))?.click());
  await page.type('textarea', 'cold open then reveal, three shots');
  await clickBtn('Propose');
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => x.textContent.includes('Approve & render')), { timeout: 15000 });
  step('AI Director proposal shown, approval-gated', true);
  await page.screenshot({ path: join(EV, 'A-02-proposal.png') });

  // nothing may be submitted to render before the user approves
  const rendersBeforeApprove = result.http.filter((h) => h.url === '/api/bridge/render' && h.method === 'POST').length;
  step('zero render submissions before approval', rendersBeforeApprove === 0, { renderPosts: rendersBeforeApprove });

  // ---- approve → render → poll → preview ----
  await page.$$eval('button', (b) => b.find((x) => x.textContent.includes('Approve & render'))?.click());
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.getAttribute('src'); }, { timeout: 120000 });
  const mediaSrc = await page.$eval('video', (v) => v.getAttribute('src'));
  step('render completed, preview <video> has media src', !!mediaSrc, { mediaSrc });
  await page.screenshot({ path: join(EV, 'A-03-rendered.png') });

  const vmeta = await page.evaluate(async () => { const v = document.querySelector('video'); await new Promise((res) => { if (v.readyState >= 1) res(); else { v.addEventListener('loadedmetadata', res, { once: true }); setTimeout(res, 8000); } }); v.currentTime = 9; await new Promise((res) => { v.addEventListener('seeked', res, { once: true }); setTimeout(res, 8000); }); return { duration: v.duration, w: v.videoWidth, h: v.videoHeight, currentTime: v.currentTime }; });
  step('media metadata ~12s, 1080x1920', Math.abs(vmeta.duration - 12) < 1.5 && vmeta.w === 1080 && vmeta.h === 1920, vmeta);
  step('seek to 9s honored (ranged)', Math.abs(vmeta.currentTime - 9) < 1.5, { currentTime: vmeta.currentTime });

  const rangeProbe = await page.evaluate(async (src) => { const a = await fetch(src, { headers: { Range: 'bytes=0-99' } }); const b = await fetch(src, { headers: { Range: 'bytes=999999999-' } }); return { r206: a.status, cr: a.headers.get('content-range'), r416: b.status }; }, mediaSrc);
  step('browser Range → 206 + Content-Range, bad range → 416', rangeProbe.r206 === 206 && /^bytes 0-99\/\d+$/.test(rangeProbe.cr || '') && rangeProbe.r416 === 416, rangeProbe);

  const play = await page.evaluate(async () => { const v = document.querySelector('video'); v.currentTime = 0; try { await v.play(); } catch (e) { return { err: String(e) }; } await new Promise((r) => setTimeout(r, 1400)); const ct = v.currentTime; v.pause(); return { ct, playing: ct > 0.2 }; });
  step('playback advances (video actually plays)', play.playing, play);

  await page.$$eval('.nav-item', (b) => b.find((x) => x.textContent.includes('Publish'))?.click());
  await clickBtn('Publish (private)');
  await page.waitForFunction(() => document.body.textContent.includes('published: false'), { timeout: 15000 });
  step('private publish simulated (mock receipt)', (await page.$eval('body', (b) => b.textContent)).includes('test mode: true'));
  await page.screenshot({ path: join(EV, 'A-04-publish-mock.png') });

  // ---- responsive layouts ----
  for (const [name, w, h, shot] of [['mobile', 390, 844, 'A-05-mobile.png'], ['tablet', 768, 1024, 'A-06-tablet.png'], ['desktop', 1280, 900, null]]) {
    await page.setViewport({ width: w, height: h });
    await page.$$eval('.nav-item', (b) => b.find((x) => x.textContent.includes('AI Director'))?.click());
    await new Promise((r) => setTimeout(r, 350));
    const resp = await page.evaluate(() => {
      const de = document.documentElement;
      const noOverflow = de.scrollWidth <= window.innerWidth + 1;
      const rects = [...document.querySelectorAll('.nav-item')].map((el) => el.getBoundingClientRect());
      const allVisible = rects.length === 7 && rects.every((r) => r.width > 0 && r.height > 0 && r.left >= -1 && r.right <= window.innerWidth + 1 && r.top >= -1);
      let overlap = false;
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) { const a = rects[i], b = rects[j]; if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlap = true; }
      return { noOverflow, allVisible, overlap, count: rects.length };
    });
    step(`${name}: no h-overflow, 7 nav items visible, no overlap`, resp.noOverflow && resp.allVisible && !resp.overlap && await page.$('.unified-studio') !== null, resp);
    if (shot) await page.screenshot({ path: join(EV, shot) });
  }

  // ---- Timeline export from the REAL (trimmed) editor state → must produce a SUCCESSFUL render ----
  await goTimeline();
  const tlExport = await page.evaluate(() => { const e = window.__minuTest.exportNow(); return e && e.doc ? e.doc.timeline.tracks.reduce((n, t) => n + t.clips.length, 0) : 0; });
  await clickBtn('Export current edit → render');
  // the timeline project id is preview-3shot-0001; a successful render sets the <video> src to its media
  const tlRendered = await page.waitForFunction(() => { const v = document.querySelector('video'); return v && /preview-3shot-0001\.mp4/.test(v.getAttribute('src') || ''); }, { timeout: 120000 }).then(() => true).catch(() => false);
  const tlIssues = await page.$$eval('.issues li', (els) => els.map((e) => e.textContent)).catch(() => []);
  step('Timeline export → successful render job (video src = timeline media, ≥3 clips, no issues)', tlRendered && tlIssues.length === 0 && tlExport >= 3, { rendered: tlRendered, clips: tlExport, issues: tlIssues.slice(0, 3) });
  await page.screenshot({ path: join(EV, 'A-07-timeline.png') });

  // ---- save draft → reload → reopen draft (trims must survive) ----
  await clickBtn('Save draft');
  await new Promise((r) => setTimeout(r, 400));
  const savedMsg = await page.$eval('.draft-msg', (e) => e.textContent).catch(() => '');
  step('save draft persisted', /Draft saved/.test(savedMsg), { msg: savedMsg });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.unified-studio', { timeout: 15000 });
  await page.waitForFunction(() => window.__minuTest && window.__minuTest.clipCount() > 0, { timeout: 10000 });
  await goTimeline();
  await clickBtn('Reopen draft');
  await new Promise((r) => setTimeout(r, 500));
  const reopened = await page.evaluate(() => { const e = window.__minuTest.exportNow(); const by = (id) => { const c = e && e.doc ? e.doc.timeline.tracks.flatMap((tr) => tr.clips).find((x) => x.clip_id === id) : null; return c ? [c.trim_in_s, c.trim_out_s] : null; }; return { msg: document.querySelector('.draft-msg')?.textContent || '', c1: by('c1'), c2: by('c2'), m1: by('m1') }; });
  const trimsSurvive = reopened.c1 && reopened.c1[0] === 1 && reopened.c1[1] === 5 && reopened.c2 && reopened.c2[0] === 2 && reopened.c2[1] === 5 && reopened.m1 && reopened.m1[0] === 2 && reopened.m1[1] === 10;
  step('reopen draft restores all 3 edited clips (trims survive reload)', /reopened/i.test(reopened.msg) && trimsSurvive, reopened);

  // ---- daemon restart persistence (owner A still set) ----
  const aJob = await page.evaluate(async (origin) => {
    const e = window.__minuTest.exportNow(); if (!e || !e.doc) return { err: 'no export' };
    const r = await fetch(`${origin}/api/bridge/render`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: e.doc }) });
    const j = await r.json(); let st = j.status, media = null;
    for (let i = 0; i < 40 && st !== 'succeeded' && st !== 'failed'; i++) { await new Promise((x) => setTimeout(x, 1500)); const s = await (await fetch(`${origin}/api/bridge/job`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ job_id: j.job_id }) })).json(); st = s.status; if (s.result) media = s.result.media_name; }
    return { job_id: j.job_id, status: st, media };
  }, ORIGIN);
  result.restart.ownerAJob = aJob;
  step('owner A render for restart test succeeded', aJob.status === 'succeeded' && !!aJob.media, aJob);

  await stopBridge();
  await startBridge();            // real daemon restart (same SQLite job_owners file)
  result.restart.restarted = true;
  await new Promise((r) => setTimeout(r, 500));

  const aMediaAfter = await page.evaluate(async (origin, name) => (await fetch(`${origin}/api/bridge/media/${name}`, { headers: { Range: 'bytes=0-99' }, credentials: 'include' })).status, ORIGIN, aJob.media);
  step('after daemon restart: owner A media still 206 (persisted)', aMediaAfter === 206, { status: aMediaAfter });

  // switch to owner B and prove ownership (SQLite) + media scoping survived the restart
  await page.deleteCookie({ name: 'sid', domain: '127.0.0.1', path: '/' });
  await page.setCookie({ name: 'sid', value: 'tokB', domain: '127.0.0.1', path: '/' });
  const bJobCheck = await page.evaluate(async (origin, jid) => (await fetch(`${origin}/api/bridge/job`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ job_id: jid }) })).status, ORIGIN, aJob.job_id);
  step('after restart: owner B denied owner A job (403, SQLite ownership survived)', bJobCheck === 403, { status: bJobCheck });
  const bMediaAfter = await page.evaluate(async (origin, name) => (await fetch(`${origin}/api/bridge/media/${name}`, { headers: { Range: 'bytes=0-99' }, credentials: 'include' })).status, ORIGIN, aJob.media);
  step('after restart: owner B cannot fetch owner A media (404)', bMediaAfter === 404, { status: bMediaAfter });

  // ---- owner B unauthorized render (async authz fail, never succeeds) ----
  const bRender = await page.evaluate(async (origin) => {
    const proj = { schema_version: 'minu-edit-project-v1', project_id: 'ownerb-xxxx01', owner: { tenant_id: 'tenant-demo', owner_id: 'owner-bob' }, canvas: { width: 1080, height: 1920, fps: 30, aspect_ratio: '9:16' }, assets: [{ asset_id: 'clip-a', kind: 'video', duration_s: 6 }], timeline: { duration_s: 4, tracks: [{ track_id: 'v1', kind: 'video', clips: [{ clip_id: 'c1', type: 'media', asset_id: 'clip-a', start_s: 0, end_s: 4, trim_in_s: 0, trim_out_s: 4, z_index: 0 }] }] }, export: { container: 'mp4', video_codec: 'h264', audio_codec: 'aac', width: 1080, height: 1920, fps: 30 } };
    const r = await fetch(`${origin}/api/bridge/render`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: proj }) });
    const j = await r.json().catch(() => ({})); let last = j;
    for (let i = 0; i < 20 && last.status !== 'failed' && last.status !== 'succeeded'; i++) { await new Promise((x) => setTimeout(x, 1500)); last = await (await fetch(`${origin}/api/bridge/job`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ job_id: j.job_id }) })).json(); }
    return { submit: r.status, status: last.status, stage: last.stage || null, error: last.error || null };
  }, ORIGIN);
  result.ownerB.render = bRender;
  // Must fail specifically at the authorization stage with an AuthzError, and never succeed.
  step('owner B unauthorized render fails at authorization stage (AuthzError), never succeeds',
    bRender.status === 'failed' && bRender.status !== 'succeeded' && /authoriz/i.test(bRender.stage || '') && /AuthzError/.test(bRender.error || ''),
    bRender);

  // Exact expected-error matching: every console error must be a resource load that returned one of
  // the deliberate denial statuses (403 cross-owner job, 404 cross-owner media, 416 bad range). Anything else fails.
  const ALLOWED = new Set(['403', '404', '416']);
  const unexpectedErrors = result.consoleErrors.filter((e) => { const m = /^Failed to load resource: the server responded with a status of (\d{3}) /.exec(e); return !(m && ALLOWED.has(m[1])); });
  step('console errors are exactly the expected 403/404/416 denial probes', unexpectedErrors.length === 0, { total: result.consoleErrors.length, unexpected: unexpectedErrors });
} catch (e) {
  result.fatal = String((e && e.stack) || e); console.log('FATAL', result.fatal);
  try { if (page) { await page.screenshot({ path: join(EV, 'FAIL-state.png') }); result.failPanelText = await page.evaluate(() => document.querySelector('.panel')?.innerText || document.body.innerText.slice(0, 800)); console.log('FAIL_PANEL:', result.failPanelText); } } catch (_) {}
} finally {
  if (browser) await browser.close().catch(() => {});
  preview.close(); gateway.close(); await stopBridge();
}

const passed = result.steps.filter((s) => s.ok).length;
result.summary = `${passed}/${result.steps.length}`;
result.verdict = passed === result.steps.length && !result.fatal ? 'PASS' : 'FAIL';
writeFileSync(join(EV, 'results.json'), JSON.stringify(result, null, 2));
console.log(`\nBROWSER_QA ${result.verdict} (${result.summary})`);
process.exit(result.verdict === 'PASS' ? 0 : 1);
