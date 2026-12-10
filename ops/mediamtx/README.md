# Mini Studio MediaMTX proof of concept

This service is an optional live-stream routing layer. Mini Studio continues to capture cameras, apply preflight looks, record the program mix, and create independent camera-angle recordings locally. MediaMTX receives only the composed program stream in the first milestone.

## Endpoints

- WHIP publish: `https://stream.safenestt.com/studio-live/whip`
- WHEP view: `https://stream.safenestt.com/studio-live/whep`
- ICE media: UDP 8189 (TCP 8189 fallback)
- Internal control API: `127.0.0.1:9997` only

## Security

- DNS record is intentionally DNS-only; do not proxy WebRTC media through Cloudflare's ordinary HTTP proxy.
- Only the `studio-publisher` account can publish to `studio-live`.
- Only the `studio-viewer` account can read `studio-live`.
- Control API binds to loopback and has no public listener.
- Secrets belong in `/etc/mediamtx/credentials.env`, mode 0600, never in Git.
- The app's bearer-token fields expect `username:password`; MediaMTX accepts this form for bearer-token clients.
- The WHEP viewer token is separate from the publisher token.
- Recording is disabled on MediaMTX to avoid duplicating the Studio's local recordings.

## Installation plan

Do not run this until the VPS has been audited for existing reverse proxy, ports, firewall, and TLS automation.

1. Download the official Linux amd64 release from the MediaMTX release page and verify its published checksum.
2. Create a dedicated `mediamtx` system user and install the binary under `/usr/local/bin`.
3. Install `mediamtx.yml` as `/etc/mediamtx/mediamtx.yml`, owner root, mode 0640.
4. Generate two independent random passwords. Store publisher/viewer variables in `/etc/mediamtx/credentials.env`, owner root, mode 0600:
   - `MTX_AUTHINTERNALUSERS_0_PASS=<publisher-password>`
   - `MTX_AUTHINTERNALUSERS_1_PASS=<viewer-password>`
5. Create `/root/mediamtx-credentials.txt` (mode 0600) with the two bearer values:
   - `studio-publisher:<publisher-password>`
   - `studio-viewer:<viewer-password>`
6. Install `mediamtx.service`, validate the configuration with `mediamtx --validate-conf=/etc/mediamtx/mediamtx.yml`, then enable/start the service.
7. Add the HTTPS reverse-proxy route using the provided template only after confirming whether Nginx or Caddy currently owns the host's 80/443 listeners. Obtain a certificate for `stream.safenestt.com`.
8. Allow inbound UDP 8189 and TCP 8189 for WebRTC ICE. Keep TCP 8889 and API 9997 bound to loopback.
9. Test WHIP publish and WHEP view from Studio and a second browser.

## Rollback

Disable and stop `mediamtx.service`, remove only the dedicated `stream.safenestt.com` reverse-proxy site, and remove the two DNS records only if the user requests DNS cleanup. Do not touch other applications or shared reverse-proxy configuration.
