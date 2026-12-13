# Mini Studio MediaMTX integration

MediaMTX is an optional live-stream routing layer. Mini Studio continues to own camera pairing, preflight looks, program composition, synchronized local recording, and editing. The first integration publishes only the filtered program mix; individual camera ISO recordings remain local.

## Deployment status

Installed on the OVH VPS `vps-eebd830d` on 2026-12-10:

- MediaMTX v1.22.1, verified against the release `checksums.sha256`.
- systemd service `mediamtx.service`, enabled and running.
- Dedicated Nginx virtual host for `stream.safenestt.com`.
- Let's Encrypt ECDSA certificate with automated renewal.
- DNS-only Cloudflare A record to the OVH VPS.
- UFW allows TCP and UDP 8189 for WebRTC ICE.
- Control API binds only to `127.0.0.1:9997`.
- No Docker dependency and no change to the existing Studio or remote-desktop vhosts.

## Endpoints

- WHIP publish: `https://stream.safenestt.com/studio-live/whip`
- WHEP view: `https://stream.safenestt.com/studio-live/whep`
- WebRTC ICE: UDP 8189 (TCP 8189 fallback)
- MediaMTX HTTP handshake: loopback `127.0.0.1:8889`, exposed through Nginx HTTPS.
- Control API: loopback `127.0.0.1:9997` only.

In Mini Studio, use **Use MediaMTX · OVH** to prefill the WHIP and WHEP endpoints.

## Authentication

- `studio-publisher` can publish only to `studio-live`.
- `studio-viewer` can read only `studio-live`.
- The browser token fields accept `username:password` as a Bearer token.
- Publisher and viewer credentials are separate.
- Credentials are generated on the VPS and stored in:
  - `/etc/mediamtx/credentials.env` (root:root, mode 0600)
  - `/root/mediamtx-credentials.txt` (root:root, mode 0600)
- To display the tokens on the VPS when needed: `sudo cat /root/mediamtx-credentials.txt`. Do not paste these tokens into Git, issue trackers, or public messages.
- The Control API is not publicly exposed.
- MediaMTX recording is disabled to avoid duplicating Mini Studio's local recordings.
- Nginx exposes the WHIP/WHEP `Location` response header so the browser can manage and delete its session.
- MediaMTX WebRTC CORS allows all origins (`webrtcAllowOrigins: ["*"]`) so browser clients from any origin can reach the handshake. MediaMTX authentication still controls publish/read access; CORS does not grant stream permissions.

## Service operations

```bash
sudo systemctl status mediamtx
sudo journalctl -u mediamtx -f
sudo systemctl restart mediamtx
sudo /usr/local/bin/mediamtx --validate-conf=/etc/mediamtx/mediamtx.yml
```

## Rollback

1. Disable and stop `mediamtx.service`.
2. Remove only the `stream-safenestt` Nginx site symlink and its dedicated site file, then test and reload Nginx.
3. Remove UFW rules for TCP/UDP 8189 only if the streaming service is being fully retired.
4. Remove the DNS record only if the user requests DNS cleanup.
5. Do not touch the existing Studio, remote-desktop, or other reverse-proxy sites.
