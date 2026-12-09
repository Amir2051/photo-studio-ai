# Minu Studio — Persistent Device Registry (Phase 3)

## Scope and architecture

The registry is an OVH-local SQLite database. Supabase Auth remains the identity authority. The signaling process validates a Studio access token against Supabase Auth's `/auth/v1/user` endpoint and uses the returned immutable user ID as the device owner. No Supabase service-role key is needed.

The registry is separate from ephemeral WebSocket rooms. Device registration survives process restarts; active media rooms do not. A device is not trusted until the signed-in owner explicitly approves it. New production rooms are bound to the Supabase user who created them. The embedded editor obtains that user's access token through the existing same-origin parent-frame authentication bridge; the signaling service verifies it server-side.

## Persistence and operating-system requirements

- Set `GUEST_DEVICE_DB_PATH=/var/lib/minu-guest-signal/devices.sqlite` in the service environment.
- Set `SUPABASE_URL=https://texgwxmizyxsdzcfsjpo.supabase.co` and `SUPABASE_PUBLISHABLE_KEY` to the Minu Studio public/publishable key. The publishable key is not a service-role secret.
- Create `/var/lib/minu-guest-signal` owned by `www-data:www-data`, mode `0700`.
- Add `/var/lib/minu-guest-signal` to the service's systemd `ReadWritePaths`; retain `ProtectSystem=strict`, `ProtectHome=yes`, and all existing sandboxing.
- The SQLite main file is set to mode `0600`; the parent directory is private. WAL mode and `synchronous=FULL` are enabled.
- Back up with a SQLite-consistent backup (`sqlite3 ... '.backup ...'` or SQLite online backup API), not by copying only the live database file while WAL is active. Backups must be private and restore-tested.

## API

All paths are same-origin under `/api/devices`. Owner-management endpoints require `Authorization: Bearer <Supabase access token>`.

- `POST /pairing-challenges` — create a single-use, five-minute pairing invitation. Returns `pairingToken`, expiry and `/device-pair?challenge=...` path. Only the token hash is persisted.
- `POST /claim` — unauthenticated device claim using the high-entropy one-time invitation. Requires `name`; accepts `deviceType` (`phone`, `tablet`, `laptop`, `camera`, `microphone`, `other`) and capability labels. Returns a new device credential once and creates a `pending` record. Invitation consumption and record creation are one SQLite transaction.
- `GET /` — list only the authenticated owner's devices.
- `PATCH /:deviceId` — rename or set `status` to `approved`, `pending`, or `revoked`; owner-scoped.
- `DELETE /:deviceId` — soft-revoke the device and invalidate its prior credential.
- `GET /me` — device-credential endpoint; only approved devices can authenticate. Updates `lastSeenAt`.

The live guest WebSocket accepts a `device-auth` first-frame message (credential is not placed in the WebSocket URL). The signaling service checks that the device is approved and belongs to the owner of the room. It sends the registered name/type/capabilities to the host's source list. Authenticated devices send a credential heartbeat every 20 seconds; every heartbeat rechecks approval and ownership, updates `lastSeenAt`, and closes the connection if the credential was paused, revoked, or belongs to another owner. Ordinary one-time guest invitations remain supported as unregistered guests.

Device credentials are random high-entropy bearer tokens; only SHA-256 hashes are stored. The plaintext is returned once at claim time. Revocation rotates the stored hash, making the prior credential unusable. Re-approval of a revoked record does not restore the old credential; the device must be paired again.

A maximum of 50 registrations per owner is enforced. Device IDs and pairing tokens are opaque random identifiers. API responses never include stored credential hashes.

## Current implementation boundary

The implementation includes the persistence/authentication/API foundation, a QR-based `/device-pair` page, and a Device Manager in the Video Studio shell for listing, approving, pausing, renaming, and revoking registrations. The pairing page stores the device-scoped credential in browser local storage under a per-device key; it is never returned again by the API. The existing guest camera page automatically presents that credential over the WebSocket after the guest invitation is validated. Approved phones/tablets can contribute camera and microphone; compatible desktop browsers can choose camera or screen as the video source. Camera selection, microphone selection, camera switching, host-side multiview/source selection, and reconnect behavior use the existing WebRTC guest pipeline. The manager polls every 10 seconds while open and shows Online when a verified heartbeat was received in the last minute.

Still outside this integration: distinct audio-only microphone devices are not yet rendered as independent sources, remote role assignment is not implemented, and screen-share audio capture is not included. These remain separate follow-on tasks.

## Production rollout gate (not performed)

1. Build and test the UI/device flow before changing production.
2. Verify the actual systemd environment variable names without printing their values; confirm the correct Supabase project and public key are supplied.
3. Create the private state directory and a verified backup/restore procedure.
4. Add an Nginx `location ^~ /api/devices/` proxy to `127.0.0.1:18788` with the same origin/IP headers used for `/api/guest-rooms`.
5. Add only the state directory to systemd `ReadWritePaths`; do not weaken the existing service sandbox.
6. Deploy as a versioned release, run health/auth/pairing/revocation/restore smoke tests, then retain the previous release for rollback.

No production database, systemd configuration, Nginx configuration, or running service has been changed by this phase.
