# Third-party media runtime licenses

## FFmpeg WebAssembly

The local MP4 exporter currently uses:

- @ffmpeg/ffmpeg 0.12.15 — MIT JavaScript wrapper.
- @ffmpeg/util 0.12.2 — MIT utility package.
- @ffmpeg/core 0.12.10 — GPL-2.0-or-later WebAssembly binary.

The core binary's own configure banner reports --enable-gpl and --enable-libx264. FFmpeg's licensing documentation explains that enabling GPL components changes the resulting FFmpeg build to GPL; libx264 is GPL-licensed. See:

- https://ffmpeg.org/legal.html
- https://ffmpeg.org/doxygen/trunk/md_LICENSE.html
- https://www.npmjs.com/package/@ffmpeg/core
- https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v0.12.10

**Distribution warning:** this is a GPL-licensed media engine. Do not publish or distribute the application with this core until the product owner has chosen a compatible licensing/distribution approach and completed the corresponding-source and notice obligations. This local integration is not a legal determination that the application is GPL-compliant.

The FFmpeg core is fetched lazily on the first MP4 export and served from public/vendor/ffmpeg/. It is not included in the initial JavaScript bundle.


## Legacy FFmpeg GPL core — not included in the Video Studio deployment

The prior photo/video prototype's `@ffmpeg/core` GPL-2.0-or-later WebAssembly binary has been moved out of `public/` into a local-only development holding folder. It is not copied into the current Video Studio static build. Do not move it back into `public/` or distribute it with the app until a compatible licensing and corresponding-source decision has been made. The legacy `MediaCreatorStudio` source still contains an optional loader for that old path, but it is no longer the active Video Studio.

## Every Frame First Video Studio engine

The dedicated `/video-studio/` editor is based on the MIT-licensed brainCUT source by Braian Plaku, pinned in `vendor/braincut/`. Its upstream MIT license and direct dependency notices are retained in that folder. MediaBunny is MPL-2.0; its license text is retained under `vendor/braincut/third-party-licenses/`. PixiJS, pixi-filters, gl-transitions and other direct packages are listed in `vendor/braincut/THIRD_PARTY_NOTICES.md`.

The new editor's optional FFmpeg converter is disabled by default. The GPL-licensed `@ffmpeg/core` binary from the earlier prototype is retained outside `public/` for local reference only and is not copied into the new Video Studio build. A complete transitive dependency/model-asset audit remains a release gate.
