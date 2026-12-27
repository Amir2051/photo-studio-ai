# Minu ↔ YouTube AI Studio bridge — versioned package

The server-side bridge that enforces owner isolation, durable job ownership, owner-scoped
ranged media, and render validation. These files were QA-verified at Minu V5 rc1 (23/23
browser QA) but had lived only on the Radeon, unversioned. This package brings the exact
verified files under version control.

## Layout (after `sync-from-radeon.sh` runs)
- `gateway/bridge_endpoint.py` — bridge HTTP endpoint (127.0.0.1:8792), bearer auth, owner-scoped
- `gateway/job_store.py` — durable SQLite job-ownership store (survives restart)
- `gateway/media_util.py` — owner-scoped ranged media (206 / 416)
- `validator/bridge_render.py` — native ffmpeg compositor
- `validator/validate_project.py` — authoritative server-side project validator (render validation)
- `tests/store_test.py` — SQLite ownership unit tests (19/19 verified)
- `tests/studio_qa.mjs` — browser QA driver (test tooling; drives system Chrome via puppeteer-core)

The Minu Node gateway (`server/minu-yt-gateway.mjs`) is already version-controlled in this repo
and has since been hardened (fail-closed startup). The Radeon's `studio-qa/minu-yt-gateway.mjs`
(sha `d1e9e289…`) is the pre-hardening copy: the sync script **verifies its checksum but does
not copy it** — the repo copy supersedes it.

## Pinned checksums (8 verified source files)
See `sync-from-radeon.sh` (ALLOW table). The script rsyncs each file individually and aborts on
any SHA-256 mismatch, so only the exact verified bytes can land.

## Excluded (never copied — allowlist only)
Runtime data (`*.db`, `*.sqlite*`), credentials (`server.key`, `*.env`), and fixtures
(`studio-qa/evidence/`, rendered/fictional media). Enforced two ways: the sync script copies
only allowlisted single files, and `.gitignore` here blocks these patterns.

## How to populate (AFTER the Granite comparison finishes on the Radeon)
```bash
bash server/bridge/sync-from-radeon.sh   # verifies 8 checksums, places 7 files
git status && git add server/bridge && git commit -m "rc2(B1): version-control verified bridge files"
```
Status: **files pending copy** — scaffolding, allowlist, checksums and `.gitignore` are committed;
the verified bytes are copied only when the Radeon is free. No deploy.
