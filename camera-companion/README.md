# Minu Camera Companion

The companion is a local Node service that gives Minu Studio a controlled interface for camera adapters that browser APIs cannot reach. It currently includes an optional synthetic camera for exercising discovery and controls without camera hardware. No vendor camera adapter or camera video stream is included yet.

## Requirements

- Node.js 22.17 or newer
- Minu Studio open at `https://studio.safenestt.com` (or local Vite at `http://localhost:5173`)

## Start

From the repository root:

```sh
npm run camera-companion
```

The service binds only to `127.0.0.1:43820`. It prints a one-time pairing code that expires after five minutes. In Studio, open Live Camera or MultiCam, expand **Local Camera Companion**, enter the code, and choose **Pair**. The browser may ask permission to contact a service on your computer.

To use the synthetic PTZ device:

```sh
npm run camera-companion:simulator
```

The simulator advertises zoom, pan, tilt, focus, exposure, ISO, and white-balance controls. It validates and remembers those settings only for the lifetime of the process. It does not produce a video preview or access a physical camera.

## Pairing and security

- The listener accepts only loopback IPv4 connections and rejects unexpected host headers.
- Browser requests require an exact allowlisted Studio origin. Do not set wildcard CORS origins.
- Pairing requires the short-lived code printed to the local terminal. Five failed attempts temporarily lock pairing.
- Pairing returns a random bearer token once. The companion stores only its SHA-256 hash under the user's config directory with owner-only file permissions on Unix.
- Studio stores the token in that browser profile's local storage. **Unpair this browser** revokes the token on the companion and removes the browser copy.
- The pairing code grants local control to a browser. Keep the terminal private while the code is active.
- The Studio web client connects to the fixed loopback port `43820`.

## Adapter contract for the next stage

The TypeScript contract is in `contracts.d.ts`. An adapter has a stable `id`, human-readable `name`, `listDevices()`, and optional `setControls(deviceId, controls)`, `startPreview(deviceId)`, and `stopPreview(deviceId, sessionId)` methods. Each device descriptor has a unique adapter-owned `id` (ASCII letters, digits, period, underscore, or hyphen), `adapterId`, `label`, `model`, `connected`, and a `capabilities` map. Numeric controls report `min`, `max`, optional `step`, and current `value`; choice controls report `choices` and current `value`. The companion validates requested values against those capabilities before dispatching them.

The API intentionally keeps adapter discovery and commands behind the same paired bearer-authenticated local origin. Camera preview transport, media capture, manufacturer SDK install/licensing, device reconnection, and device-specific commands are next-stage adapter work. The preview descriptor reserves WebRTC, MJPEG, and HLS transport options, but preview endpoints are not implemented in this foundation. Do not claim hardware support until the target model and firmware have been checked on real equipment.
