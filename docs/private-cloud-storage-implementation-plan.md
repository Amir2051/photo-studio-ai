# Minu Studio Private Cloud Storage — Implementation Plan

Status: design artifact only. No production changes, database migrations, storage provisioning, credentials, or deployments have been performed.

## Decisions
- Hybrid topology: existing OVH VPS remains the application/control plane; a separate private media-storage host provides S3-compatible object storage; isolated workers perform proxy generation and remote rendering.
- Initial logical allocation: 250 GiB per account (268,435,456,000 bytes). This is a quota, not physically reserved capacity.
- Supabase Auth remains the identity authority.
- Browser receives only short-lived, narrowly scoped upload/download URLs. Storage credentials and service-role keys remain server-side.
- Existing browser OPFS/IndexedDB remains a bounded working cache and offline safety layer; it is not replaced or bulk-migrated.
- Original source media remains immutable until the user explicitly deletes it. Proxies are reproducible derivatives.
- Never pass large media bytes through n8n. n8n may orchestrate metadata/events/jobs; direct multipart transfers go from browser to object storage.

## Existing application facts
- Supabase project: texgwxmizyxsdzcfsjpo (us-west-2).
- Current Phase 2 application authentication is Supabase Auth.
- Existing public tables: gallery_shares and style_recipes_sync; do not repurpose either.
- Existing private gallery-shares bucket is for client galleries and must remain unchanged.
- Editor persists project documents in IndexedDB and proxy/converted media in OPFS with an IndexedDB fallback.
- Current OVH VPS-2: 4 vCPU, 8 GiB RAM, 75 GB primary disk. Keep it for application/control-plane duties; it is not sufficient as the permanent media volume for a multi-user 250 GiB allocation service.
- Main Kali checkout has uncommitted work; use the clean Phase 2 worktree only. Do not reset or clean the main checkout.

## Proposed topology
1. Browser / Minu Studio: authenticate with Supabase; call the application API to initiate/complete uploads, list/delete objects, mint downloads; transfer bytes directly to object storage using short-lived signed URLs; edit using remote proxies; retain only a bounded local cache.
2. OVH application/control plane: validate Supabase JWTs server-side; resolve authenticated UID (never trust client-supplied owner UID); enforce quota, reservations, object ownership, MIME allowlists and lifecycle; mint narrowly scoped S3 presigned URLs; never expose storage credentials.
3. Dedicated storage host: private S3-compatible object storage (MinIO or maintained compatible alternative), separate encrypted data volume, versioning/lifecycle where supported, private network or tightly restricted ingress, TLS at trusted edge.
4. Processing workers: queue-backed workers for FFmpeg proxies, thumbnails, waveforms, integrity checks and remote exports; credentials scoped to assigned job/object prefix.
5. Supabase: Auth remains authoritative; Postgres stores storage accounts, quota counters, reservations, object metadata and job metadata; RLS enforces per-user reads/writes; privileged quota mutations occur only through trusted server-side functions/API.

## Quota and object model
- One storage account per Auth UID; default logical quota 250 GiB.
- Track committed bytes and reserved bytes separately to prevent concurrent uploads exceeding quota.
- Object states: pending, uploaded, verified, processing, ready, failed, deleting, deleted.
- Count original media and retained exports against quota. Count retained proxies according to product policy; never silently exclude large derivatives.
- Multipart upload reserves expected bytes before issuing upload credentials. Completion verifies actual size/checksum before converting reservation to committed usage.
- Failed/abandoned reservations expire and are reconciled server-side.
- Deletion is two-step, audited and confirmed by storage; no blind object deletion on client request.

## Proposed API contract (not implemented)
- POST /api/storage/uploads — Auth: Supabase bearer token. Input: projectId, filename, contentType, expectedBytes, optional checksum. Server validates ownership, type, quota; creates reservation and multipart upload; returns uploadId, objectId and short-lived part URLs/instructions.
- POST /api/storage/uploads/:uploadId/complete — verifies multipart completion, actual size/checksum; marks object verified and reconciles quota.
- GET /api/storage/objects?projectId=... — metadata only for caller-owned objects.
- POST /api/storage/objects/:objectId/download — returns short-lived signed GET URL after owner authorization.
- DELETE /api/storage/objects/:objectId — controlled deletion after checking references/retention.
- GET /api/storage/usage — quotaBytes, usedBytes, reservedBytes, availableBytes and category totals.
- POST /api/storage/projects/:projectId/sync — stores project JSON/version metadata; optimistic concurrency via revisions. Project documents are distinct from media bytes.

All endpoints must rate-limit, validate types/sizes, log security events, and return non-enumerating errors for cross-account object IDs.

## Proposed database migration (NOT APPLIED)
Create new tables only; do not alter/repurpose existing gallery/style tables:
- storage_accounts(owner_uid UUID PK references auth.users(id), quota_bytes, used_bytes, reserved_bytes, created_at, updated_at)
- storage_objects(id UUID PK, owner_uid UUID, project_id TEXT, object_key TEXT UNIQUE, category, original_name, content_type, size_bytes, checksum, state, created_at, updated_at, deleted_at)
- storage_upload_reservations(id UUID PK, owner_uid UUID, object_id UUID, expected_bytes, expires_at, state, created_at)
- storage_jobs(id UUID PK, owner_uid UUID, object_id UUID, job_type, state, progress, error_code, created_at, updated_at)

RLS: authenticated users may select only their own account/object/reservation/job metadata. Direct client mutation of quota counters, object keys, object states, reservations and jobs is denied. Trusted server-side API/service role or narrowly scoped SECURITY DEFINER functions perform writes. No public buckets or anonymous policies.

Signup provisioning: use a reviewed idempotent server-side provisioning flow or carefully reviewed Auth trigger after migration approval. Existing two Auth accounts must be backfilled only after the migration and provisioning plan is approved. Never reset/rewrite their account data.

## Security and reliability requirements
- TLS in transit; encryption at rest on storage volumes and backups.
- Unique, server-generated object keys; never use user-supplied paths as storage keys.
- Signed URLs short-lived and bound to one object/multipart operation.
- Verify JWT server-side; ignore client-provided UID.
- RLS and API authorization both enforce owner isolation.
- Upload size/type checks, checksum verification, multipart abort/expiry, rate limits and abuse controls.
- Audit quota changes, upload completion, downloads where appropriate, deletion, administrative access and worker operations.
- Back up object data and metadata independently; test restore before production use.
- Storage failure must not corrupt local projects or silently discard edits.
- Offline edits queue locally and sync with explicit conflict handling.
- Never automatically delete originals to save space.

## Rollout gates
A. Choose/identify storage host and capacity, disk redundancy, network path, backup target and recovery objective.
B. Review and approve schema/RLS migration before applying it.
C. Implement server-side storage API and unit/integration tests.
D. Provision non-production storage and test isolation, resumable transfers, checksums, quota races, expiry and restore.
E. Add opt-in cloud project/media sync and Cloud Workspace UI behind a feature flag.
F. Add proxy worker and verify original-to-proxy relinking and full-quality export.
G. Add remote rendering only after queue isolation, resource limits and recovery are proven.
H. Roll out gradually; preserve local-only workflows and provide migration/rollback.

## Explicitly not done
- No Supabase SQL/migration executed.
- No Storage bucket created or changed.
- No OVH package/service/configuration/disk changed.
- No storage credentials created or read.
- No production application code deployed.
- No existing project/user data moved or deleted.
