# Minu unified studio — RC2 runtime configuration candidate

Minu remains the single user-facing editor. The YouTube plugin is a server-side
render/publish provider. The existing local editor stays the default unless built
with `VITE_MINU_UNIFIED_STUDIO=1`. The unified entry is
`/video-studio/unified/`; forward `/api/bridge/*` on that same HTTPS origin to the
loopback Node gateway. Do not expose Python or Node ports directly to LAN/Internet.

## Provisioning (operator, isolated first)
Create a dedicated mode-0700 runtime directory, separate from both repositories,
with a mode-0600 `owners.json` containing `{}`. Use the example configuration
below as a checklist, not a live secret file. Generate a new random 48-byte
bridge key and provision it privately to both services. The renderer deliberately
loads an empty environment file and isolated jobs/media/output paths; never copy
the live plugin .env. The installed plugin source and its Python environment
provide the actual render job pipeline. Native ffmpeg/ffprobe and Pillow are
required; use the packaged DejaVu font subset.

With private variables loaded in the shell:
```sh
/path/to/plugin/.venv/bin/python server/bridge/gateway/bridge_endpoint.py
NODE_ENV=production node server/minu-yt-gateway.mjs
```

Each verified Supabase JWT must have the correct issuer, audience and immutable
subject. Configure the real project's asymmetric JWKS and a trusted tenant claim.
For a private single-user workspace explicitly set AUTH_TENANT_CLAIM=sub.
Never use user_metadata, a preview cookie or a guessed owner in production.
The existing Minu Supabase project was unreachable during readiness checks;
verify the correct active project and asymmetric signing configuration before
enabling the feature in production.

Register licensed/user-provided media only with the operator's explicit verified
owner assignment; this copies bytes, checks size, hashes, and atomically installs
an owner-scoped manifest entry. It does not overwrite or expose local paths:
```sh
python3 server/bridge/gateway/register_asset.py --tenant OWNER_TENANT --owner OWNER_ID --asset clip-01 --source /absolute/approved/clip.mp4
```
Browser imports download only authorized assets. This does not yet implement
arbitrary browser-to-server media ingestion. Draft reopen rechecks asset ownership.

## Private upload and AI
Both real private upload and the actual local RZ Director are disabled by default.
To enable them, provision the explicit optional configuration in the example
file. Approve a single owner-to-YouTube-channel binding and isolated render media
root before a real private upload. Keep the real provider API key server-only.
No public/unlisted/scheduled publish, duplicate retries, or paid AI provider calls
are enabled. The offline shot template is not an AI model. OpenAI/Claude remain
disabled until their own provider and budget approvals.

## QA
The original RC2 source manifest remains as lineage; the candidate has a separate
manifest. Run backend native-render, register-asset, runtime, store and gateway
tests, then root/vendor tests and build. The genuine-route browser QA uses an
ephemeral signed JWT, fictional silent video, local provider fixture, real ffmpeg
and a mock publish only. No production deployment or real OAuth calls are part of
this rehearsal.
