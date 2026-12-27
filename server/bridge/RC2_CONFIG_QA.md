# Minu RC2 configuration candidate — Dec 25, 2026
Base: 5971057838829c63c581cb2cc865efa3f9da2003. Dedicated Radeon worktree;
not merged, deployed, connected to real provider accounts or published.

## Verified
- Typecheck: passed. Root 257 tests; nested editor 570 passed, one skipped.
- Node gateway, signed-JWT, fail-closed configuration, private-publish provider
  fixture, local-director fixture and schema/publish guard: 34 runner tests passed.
- Python: durable store 19/19, runtime config 7/7, registration 1/1 (six concurrent
  registrations and negative overwrite/path tests). Native fixture separately
  rendered actual FFmpeg 320×240, 4 seconds, H264/AAC, title absent/present/absent
  at frames 29/60/90, 206 partial, 416 invalid, 403 cross-owner job, 404 cross-owner
  media, 401 anonymous. Title layout checks use x as left and y as vertical center
  matching the editor, in 1080×1920 and 1920×1080. No pixel-exact font claim.
- Built genuine unified editor, no forbidden QA hooks or preview route in bundle.
- Real Chromium: 15/15 on exact final build with ephemeral signed JWT/JWKS and
  owner A/B plus anonymous. Three-shot local-provider fixture, approval gate,
  actual timeline mount, draft save, real 12-second server render, authenticated
  ticket/range seek to 9s, private mock receipt, reload/reopen with reauthorized
  source bytes, owner B empty library/denied A source, anonymous UI fails closed.
  No page errors. Evidence is retained locally in rc2-browser-evidence/ (not
  shipped to the public bundle); all video assets are fictional and silent.

## Release blockers and deliberately disabled functionality
- The existing configured Minu Supabase project does not resolve from the Acer
  or Radeon, and the connected account cannot access that project. Confirm a
  real active project, actual JWT issuer/JWKS and sign-in. The fictional signed
  JWT smoke is not production sign-in proof.
- Set up the final same-origin HTTPS reverse proxy and private runtime on an
  explicitly approved staging host. Verify provider/channel ownership and run
  an authorized private upload smoke only after approval; no public publish.
- Real local RZ director off until a validated model is chosen; OpenAI/Claude
  provider selection remains disabled. Offline shot template is explicit.
- Browser-local recordings/files require explicit operator registration before
  server render; direct server uploads and richer cinematic effects remain
  future work. Unsupported styles/effects rejected instead of silently lost.
- No deploy, main merge, real YouTube upload, paid compute or OAuth changes.
