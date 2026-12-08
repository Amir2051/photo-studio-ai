# Every Frame First — Video Studio technical research

Research date: 2026-11-08

## Product decision

Build a dedicated, local-first nonlinear video editor. Keep photo editing as a separate workspace. Do not treat a template renderer or an AI video-generation endpoint as the editing engine.

## Existing application audit

The current `MediaCreatorStudio` is functional but is an early editing foundation:

- Local file picker and drag/drop import for video and audio.
- HTML video preview and a six-lane timeline (three video, three audio).
- Clip split, move, trim, playback rate, basic framing and color sliders.
- Web Audio playback processing and FFmpeg.wasm MP4 export.
- Text overlays and manually timed subtitle cues.

Gaps before calling this professional:

- No durable video-project save/reopen or media relinking workflow.
- No true source/program monitor workflow, media-bin thumbnails, track lock/visibility/mute, snapping, ripple/rolling/slip/slide editing, or linked A/V operations.
- The current transition control is only a clip fade-in, not a transition between adjacent clips.
- Color controls are basic per-clip adjustments; no scopes, curves, wheels, LUT workflow, adjustment layers, masks or keyframe animation.
- Export copies each entire input file into FFmpeg.wasm's virtual filesystem and is CPU/memory constrained for large footage.
- Browser-native preview codec support varies; accepting an extension does not guarantee that the browser can decode it.

## Open-source editor candidates inspected

### FreeCut — strongest feature reference / potential donor

Repository: https://github.com/walterlow/freecut

- Repository license: MIT (retain its copyright and license notice if code is reused).
- React + TypeScript, WebGPU/WebCodecs, Web Workers, OPFS/File System Access API, IndexedDB, MediaBunny, Zustand.
- Its documented editing model includes multi-track clips, linked A/V, ripple/rolling/slip/slide, source/program monitors, keyframes, GPU color scopes, LUTs, masks, compositing, transitions, audio mixing, proxies, relinking, autosave and multiple export containers/codecs.
- It is a large, feature-rich application rather than a small drop-in component. A separate build or selective extraction is safer than copying its whole source tree into the existing app.
- Its own README recommends a modern Chromium browser; WebGPU and File System Access capabilities need feature detection and fallback behavior. Firefox support must be tested before promising the full GPU workflow.
- Reuse requires preserving the MIT notice and auditing bundled/transitive dependency licenses, especially any LGPL or model/asset notices.

### brainCUT — smaller architectural reference

Repository: https://github.com/swimmingbrain/braincut

- Repository license: MIT.
- Svelte 5, MediaBunny, WebCodecs, PixiJS/WebGL, gl-transitions, Web Audio, IndexedDB and OPFS.
- Strong reference for a browser editor with local files, multi-track timeline, 67 GPU transitions, 44 video effects, 10 audio effects, keyframes and WebCodecs export.
- Its dependency notices identify MediaBunny as MPL-2.0 and document shader-specific licenses in the transition collection. Preserve third-party notices if any source/dependency is adopted.
- WebGL compositing is a useful compatibility path where WebGPU is unavailable.

## Commercial APIs and what they actually do

| Provider | Real capability | Appropriate use here | Not a substitute for |
|---|---|---|---|
| Shotstack | REST API for timeline-based video/image/audio edits, asset ingest/hosting and cloud rendering from JSON tracks/clips | Optional cloud render queue, automated variants, server-side export | A full interactive NLE UI and local editing engine |
| Creatomate | REST API for template creation/modification and video rendering; can also accept a RenderScript | Template-driven promos, intros, social variants and batch output | A full freeform timeline editor with source footage workflows |
| Cloudinary | Video upload, asset management, delivery/player, URL transformations, AI analysis and related media APIs | Optional media storage/delivery, transcoding/optimization, analysis | A full nonlinear editor |
| Adobe Premiere Pro | UXP, C++ SDK and CEP plugin/extension APIs for extending Premiere itself | Integration/plugin development with an installed Premiere Pro workflow | A hosted API that embeds Premiere's editing engine in our app |

## Recommended architecture

1. **Editor core stays local-first:** MediaBunny for container demux/mux and metadata, WebCodecs for decode/encode when supported, WebGL/PixiJS for compositing/effects fallback, WebGPU acceleration where available, Web Audio for preview/mixing, and FFmpeg/native worker fallback for codec conversion/export.
2. **Project model is authoritative:** versioned sequence/track/clip/effect/keyframe data; undo/redo command history; autosave; media IDs and relinking; proxies for high-resolution sources.
3. **Large media never goes through React state or Base44 entities:** store files through OPFS or user-selected filesystem handles, with IndexedDB project metadata. Base44 stores account-scoped project metadata only if/when cloud sync is enabled.
4. **Optional cloud services are adapters:** Shotstack for cloud rendering, Cloudinary for optional asset hosting/transform delivery, and Creatomate for template/batch output. API keys remain server-side; no provider key is shipped to the browser.
5. **AI is an optional assistant:** transcription, scene detection, caption drafting and generative operations can call separately configured providers, but every edit must become inspectable timeline data and remain manually editable.

## API-key conclusion

An API key can outsource cloud rendering, hosting, template automation or AI operations. No inspected vendor provides a drop-in, general-purpose interactive NLE that replaces our editor UI and local project model. The core editor should therefore be built/assembled from open-source components; vendor APIs remain optional adapters rather than hard dependencies.

## Immediate product priorities

- Make Video Studio the primary destination and put an unmistakable **Import video footage** action above the fold.
- Build a real media bin and persistent project open/save/relink workflow.
- Replace the basic timeline with track controls, snapping, ripple/rolling/slip/slide, linked A/V, markers, zoom and frame-accurate navigation.
- Add a true effects/keyframe system and professional color tools (scopes, curves, wheels, LUTs).
- Move preview/render work off the UI thread; use proxies and streaming/chunked processing for large media.
- Validate every control against the actual export graph so preview and final render match.
- Test in Firefox and Chromium; feature-detect WebGPU/WebCodecs and provide explicit fallbacks instead of pretending unsupported codecs work.

## Integration decision (2026-11-08)

**Selected engine foundation: brainCUT, pinned at `2499a0f902e6cf833df1c1f8340de4244c7d7bc2`.** It is a better compatibility choice for this product because its own browser-support documentation explicitly allows Firefox and Safari to edit/export with reduced codec support, whereas FreeCut documents recent Chromium as its supported path. FreeCut remains a valuable source/architecture reference, but it is not being blindly embedded as the primary editor.

The brainCUT source is retained under `vendor/braincut/` with its MIT license, upstream commit, and direct dependency notices. Its built static app is mounted under `/video-studio/` as an isolated same-origin editor workspace. The main React photo editor remains separate.

### Licensing guardrail

- brainCUT source is MIT.
- MediaBunny is MPL-2.0; preserve its notice and make source available for any modifications to MPL-covered files.
- PixiJS, pixi-filters, gl-transitions and the listed direct dependencies retain their declared notices.
- The optional `@ffmpeg/core` binary is GPL-2.0-or-later in the prior build configuration. It is not included in the new video editor and the converter mirror is disabled by default. A separately licensed FFmpeg core or a compatible conversion service must be selected before enabling conversion in a distributed product.
- A complete transitive dependency and model-asset license audit is still required before public distribution.
