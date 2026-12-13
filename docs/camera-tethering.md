# Camera tethering support

## Current web capture

Minu Studio uses the browser Media Capture API for directly connected video devices. A USB webcam, OBSBOT camera in UVC mode, or HDMI capture card appears as a video input when the operating system exposes it to the browser. The editor can preview and record that feed.

The Camera Hardware Controls panel reads each active track’s reported capabilities and offers only settings that the browser and device expose. Changes use `MediaStreamTrack.applyConstraints()`; color looks remain separate software adjustments in the editor.

The browser path does not provide camera-body capture or a universal vendor-control protocol. A capture card carries picture into the editor, but it does not provide shutter, aperture, ISO, or focus control back to the camera.

## Adapter paths

| Camera connection | Video path | Hardware control path |
| --- | --- | --- |
| USB UVC webcam or camera | Browser camera input | Browser-reported track capabilities |
| HDMI camera + UVC capture card | Browser camera input | Camera body remains controlled separately |
| OBSBOT Tiny / Meet | UVC input | OBSBOT OSC through OBSBOT Center, or a vendor SDK adapter |
| OBSBOT Tail series | UVC, NDI, or network ingest depending on setup | Camera OSC / network control adapter |
| Sony, Canon, Nikon mirrorless | UVC/HDMI capture or SDK live view | Manufacturer SDK adapter |
| RTSP, SRT, or NDI camera | Local ingest bridge | ONVIF, vendor API, or camera-specific controls |

## Desktop companion boundary

The published editor is a static web application. It cannot open UDP sockets, load native camera SDK libraries, or ingest RTSP/NDI/SRT directly. Those features need a small companion service on the user’s computer. The companion should bind to loopback only, require an explicit Studio pairing token, and expose one adapter API to the editor.

Each vendor adapter should report its capabilities, support discovery and connection, expose available controls, and return video and captured media through a common interface. SDK binaries must be installed by the user from the camera vendor when their license does not permit redistribution. Unknown controls should stay unavailable rather than being guessed.

## Hardware-free development

The initial companion foundation is in `camera-companion/`: it binds to loopback, pairs a Studio browser with a one-time terminal code, stores only token hashes locally, and exposes a capability-checked adapter API. `npm run camera-companion:simulator` adds synthetic PTZ controls to exercise pairing and command flow. The simulator does not generate video. Real hardware remains necessary to claim verified support for a specific model and firmware.

## Local companion foundation

The local companion now runs as a Node service, pairs through a one-time code printed in the local terminal, restricts connections to loopback, checks the exact Studio origin and host, and stores only hashes of browser bearer tokens. Studio exposes pairing, device discovery, capability controls, and revocation in Live Camera and MultiCam. `camera-companion/contracts.d.ts` defines the adapter boundary and preview session shape for the next stage. The simulator exercises pairing and camera control requests without attached hardware; it does not produce video. See `camera-companion/README.md` for setup and operating details.
