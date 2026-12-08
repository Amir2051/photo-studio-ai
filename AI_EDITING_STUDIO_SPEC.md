# Every Frame First Studio — AI Editing Studio Specification

Status: implementation specification
Project: existing Every Frame First Studio repository
Principle: AI does the editing work; the user remains the director.

## 1. Product direction

Extend the existing photo, podcast, and video application into a professional editing studio. Use automated editing workflows such as CutAI as product inspiration, not as a source to copy. Preserve the existing photo editor and local-first media workflow.

The editor must combine:
- An AI editing assistant that analyzes real uploaded media and proposes concrete edits.
- A non-linear, multitrack timeline that remains fully editable by the user.
- A media-processing pipeline that executes approved edits and creates actual output files.
- Manual controls for every operation; AI must never become a required step.

## 2. Repository baseline observed

The current working branch is `fix/photo-studio-core-repair`, at commit `65ca09a`, and was reported 27 commits behind its configured remote at inspection time.

The working tree already contains modified tracked files and numerous untracked files. Do not reset, clean, stash, checkout another branch, pull, or overwrite existing local work without separate explicit approval.

Existing video/podcast foundations observed:
- `src/components/MediaCreatorStudio.tsx`: current creator workspace and editing UI.
- `src/lib/mediaTimeline.ts`: clip timing, splitting, and source-time mapping.
- `src/lib/mediaExportGraph.ts`: FFmpeg filter graph construction, overlays, subtitles, and audio mixing.
- `src/lib/mediaFfmpeg.ts`: browser FFmpeg.wasm loader.
- `src/lib/mediaImport.ts`: local video/audio file classification and import types.
- `src/lib/mediaWaveform.ts`: waveform peak extraction.
- `@ffmpeg/ffmpeg`, `@ffmpeg/core`, Web Audio, React, TypeScript, Zustand, Fabric, and PixiJS are already present in the package manifest.

The current product is local-first. Original media is imported in the browser; do not upload user media to a cloud provider by default.

## 3. AI editing workflow

1. Import media locally and create a durable project/media record.
2. Extract metadata and generate analysis derivatives where supported.
3. Transcribe speech with word-level timestamps and speaker labels when available.
4. Analyze silence, pauses, filler words, repeated phrases, likely mistakes, scene changes, highlights, and audio quality.
5. Present findings with evidence: source media ID, time range, transcript span, analysis method/provider, confidence, and limitations.
6. Convert accepted recommendations into explicit timeline commands/operations.
7. Preview the proposed result before execution.
8. Let the user approve, reject, or revise each recommendation or a selected group.
9. Execute approved operations through the media engine and render a new output.
10. Preserve the original source, project history, and ability to undo/revise.

AI output must be treated as suggestions, not facts. Do not silently delete content or claim certainty when analysis is ambiguous.

## 4. Core capabilities

### AI-assisted editing
- Speech transcription and transcript-based navigation/editing.
- Silence and pause detection.
- Filler-word and repeated-phrase detection.
- Candidate mistake/retake identification.
- Highlight and short-clip suggestions.
- Scene/shot boundary detection.
- Audio issue detection and cleanup suggestions.
- Natural-language edit requests translated into inspectable timeline operations.
- Caption drafting, title suggestions, and social aspect-ratio variants.

### Manual editing
- Multitrack video and audio timeline with waveforms.
- Frame/time accurate split, trim, move, and track assignment.
- Transcript-linked editing.
- Titles, captions, overlays, transitions, and markers.
- Per-clip color controls and a path toward curves, masks, keyframes, and adjustment layers.
- Audio gain, EQ, compression, noise reduction, and mixing.
- Undo/redo and non-destructive effect/operation stacks.

### Export
- Execute the actual project timeline through FFmpeg or a suitable browser/native media engine.
- Export common landscape, portrait, and square deliverables.
- Support subtitle sidecars and burned-in captions.
- Report codec/browser/worker limitations accurately.
- Avoid copying unnecessarily large source media into memory or a single FFmpeg virtual filesystem when a streaming/proxy strategy is available.

## 5. Data and safety model

- Original recordings are immutable source assets.
- Edits are represented as versioned project/timeline data, not destructive source-file changes.
- Every AI recommendation has a stable ID and explicit status: proposed, approved, rejected, applied, or failed.
- Store provenance for analysis: provider/model, processing time, source IDs, timestamp ranges, confidence, and known limitations.
- Store transcript segments with source timestamps and speaker metadata when available.
- Undo/redo must cover both manual and AI-generated timeline changes.
- Preview and export must use the same authoritative project state.
- No cloud upload, external publishing, production deployment, account connection, or paid provider usage without explicit user approval.
- Keep API credentials server-side; never expose secrets in browser bundles or logs.
- Fail honestly when a provider, codec, or analysis capability is unavailable. No mock success or fabricated analysis.

## 6. Suggested architecture

- Project model: versioned project, sequence, tracks, clips, media assets, effects, keyframes, transcript segments, markers, and operation history.
- Media storage: local OPFS/File System Access where supported, with IndexedDB metadata and fallback behavior.
- Preview: browser-native decode/WebCodecs where supported, Web Audio for audio, and GPU compositing with feature detection/fallbacks.
- Processing: FFmpeg for reliable media transforms/export; use workers/proxies/chunking where practical to control memory.
- AI adapters: provider-neutral interfaces for transcription, speech analysis, scene analysis, and language-model edit planning.
- AI edit planner: validated schema that emits timeline operations only; never runs arbitrary model-generated shell commands or FFmpeg arguments.
- Execution: deterministic compiler from validated project operations to media-engine operations/filter graphs.
- UI: analysis panel, transcript editor, proposal review/approval controls, preview, and existing timeline.

## 7. Implementation phases

### Phase 0 — Baseline and safety
- Record current Git status and baseline commit.
- Inspect current routes, editor component, timeline model, persistence, and tests.
- Keep all existing local changes intact.
- Identify existing feature coverage and regressions before modifying behavior.

### Phase 1 — Durable project and operation model
- Add versioned project/timeline schema and migrations.
- Add immutable source-asset references and project save/reopen.
- Add typed, validated edit operations and operation history.
- Add tests for serialization, validation, and undo/redo.

### Phase 2 — Transcript and media analysis
- Add provider-neutral transcription/analysis contracts.
- Implement transcript segment model and timeline synchronization.
- Add silence/filler/highlight analysis adapters only where a real provider or deterministic signal-processing implementation exists.
- Display provenance, confidence, and unavailable states.

### Phase 3 — AI proposal and approval workflow
- Convert model recommendations into validated timeline operations.
- Show before/after previews and exact time ranges.
- Support individual approve/reject/edit and batch approval.
- Keep proposed changes separate from the active project until approved.

### Phase 4 — Editing and render execution
- Compile approved project state into the existing FFmpeg/export pipeline.
- Add tests that compare expected edit graph behavior and timeline timing.
- Add render progress, cancellation, failure recovery, and output validation.
- Preserve original media and allow re-render after revisions.

### Phase 5 — Professional editing depth
- Expand track controls, snapping, linked A/V, transitions, keyframes, masks, color tools, audio processing, and social exports.
- Prioritize durable project/media management and correctness over decorative UI.
- Add browser capability detection and fallback behavior.

## 8. Acceptance criteria

A feature is not complete merely because the UI displays a control or a mock analysis result.

- Imported source media remains unchanged.
- Projects can be saved, reopened, and relinked without losing timeline state.
- Transcript timestamps align with the source media.
- AI proposals identify the exact source and time range and can be individually reviewed.
- Rejecting a proposal leaves the project unchanged.
- Approving a proposal creates a reversible timeline operation.
- Preview and final export reflect the same approved timeline.
- Export produces a playable file whose duration, tracks, and edits match the project.
- Provider/codec failures are visible and do not produce false-success states.
- Existing photo editing and current media import/edit/export behavior remain covered by regression tests.

## 9. Immediate engineering guardrails

- Do not replace the existing editor or start a disconnected application.
- Do not rewrite the photo editor as part of the video milestone.
- Do not pull/rebase/reset the current branch while the working tree is dirty.
- Do not overwrite pre-existing untracked work.
- Work in small, reviewable changes and run focused tests plus typecheck/build after each meaningful increment.
- Keep this document as the product/engineering contract and update it when implementation decisions materially change.


## 10. Implementation log — Phase 1 security baseline (2026-11-15)

Implemented in the existing brainCUT source and rebuilt into `public/video-studio/`:
- Removed URL-query activation of the localhost agent bridge. The bridge can only be enabled from the editor's explicit Preferences/command action.
- Made local-agent connection consent session-only. Legacy persisted `claudeBridge=true` values are reset to off at startup and are not written as durable consent.
- Added a fail-closed approval callback to the agent tool dispatcher. Only `status`, `get_timeline`, `list_media`, and `catalog` are read-only; every other tool call requires an explicit per-call approval. Missing approval handlers and denied prompts reject the operation before its handler runs.
- Added visible-tab/browser-confirm checks so background tabs or unavailable approval prompts cannot authorize writes. This is an interim safety gate; replace the native confirmation with a first-class proposal review panel before introducing AI-generated edit batches.
- Added upload destination validation: HTTPS is required for remote export uploads, HTTP is allowed only for loopback development, and URL credentials are rejected.
- Added incoming call payload size/shape checks, protocol-version validation, and duplicate in-flight call-ID rejection.
- Scoped the root service worker's cache cleanup to the `every-frame-first-shell-` namespace so it cannot delete unrelated nested-app caches.
- Updated editor preferences help text and the bundled editor README to describe the consent and approval behavior.

Verification after implementation:
- brainCUT unit tests: 251 passed across 22 files.
- brainCUT Svelte diagnostics: 0 errors, 0 warnings.
- brainCUT static production build: successful; existing chunk-size and dynamic-import warnings remain.
- Root app tests: 113 passed across 20 files.
- Root TypeScript typecheck and Vite production build: successful; the existing large-chunk warning remains.
- Rebuilt `vendor/braincut/build/` (49 generated files) and synchronized the new build to `public/video-studio/`, preserving 77 older hashed assets so already-open/cached editor clients are not broken (126 served files total). Confirmed the new approval code is present and query-based auto-connect code is absent from the generated client bundle.

Not done: no deployment, remote agent service startup, production authentication changes, AI provider connection, transcription, or media upload. The local-agent bridge remains off by default.

## 11. AI Director operating modes and 12GB GPU baseline (2026-12-07)

Product decision: design the first AI Director implementation for a dedicated 12GB NVIDIA GPU baseline. The GPU is a future hardware target, not a dependency on the current production deployment. Do not assume 16GB VRAM or multiple large models resident at once.

### Operating modes

**A. Prepare before recording**
- Build a production brief from the user's topic, format, duration, participants, and destination platforms.
- Prepare a scene/segment outline, question prompts, camera/shot plan, speaker labels, lower thirds, intro/outro, brand overlays, caption style, and export presets.
- Let the user review and adjust the plan before recording begins.
- Persist the plan as project metadata and timeline templates; do not generate or modify source footage.

**B. Live Director during recording**
- Observe recording feeds and audio levels without interrupting or modifying the original recording.
- Capture timecoded speaker changes, transcript segments, silence/quality events, scene changes, and candidate highlights.
- Build a separate non-destructive draft timeline continuously in the background.
- Provide live suggestions and optional camera-switch recommendations. Automatic camera switching must be opt-in, visibly indicated, and immediately overridable by the operator.
- If analysis falls behind, recording continues normally; queue or skip analysis rather than dropping frames or risking source capture.

**C. Auto Editor after recording**
- Turn the live markers and full source analysis into an editable rough cut.
- Propose pauses/cuts, camera selections, chapter boundaries, captions, highlights, short clips, and selected B-roll placements.
- Show source IDs and exact time ranges for proposed edits; require review/approval before publishing or external uploads.
- Render from the approved project state through BrainCUT/FFmpeg and preserve the original source media.

### 12GB GPU engineering budget

- Treat 12GB VRAM as a constrained inference/acceleration budget, not a full model-training or long-form synthetic-video budget.
- Prefer one primary quantized 7B–8B language model at a time for local planning and tool use; load specialist models sequentially or queue work rather than assuming concurrent residency.
- Use the GPU where it materially helps transcription, vision/scene analysis, and supported media acceleration. Provide CPU or explicitly approved cloud-provider fallback when a model does not fit or real-time inference cannot keep pace.
- Keep model context, batch size, resolution, and concurrent jobs configurable so memory use can be bounded. Monitor VRAM and degrade gracefully.
- Do not make a 14B model, full foundation-model training, or full-length generative video a baseline acceptance requirement. Use generative video selectively for short B-roll only when the user explicitly enables a paid provider.
- The original recording and deterministic timeline/render pipeline remain authoritative; AI inference is advisory and must never be allowed to block or corrupt capture.

### AI Director acceptance criteria

- A user can create and approve a production plan before starting a recording.
- Recording starts and continues even when AI analysis is unavailable, delayed, or disabled.
- Live analysis produces timestamped events and a separate draft timeline without altering source media.
- Manual camera/recording controls always take priority; any auto-switch mode is explicitly enabled and can be overridden immediately.
- After recording, the user can review, edit, approve, reject, and re-render the proposed timeline.
- The first supported hardware profile is validated against a 12GB VRAM ceiling, including model load, context, concurrent tasks, and fallback behavior.
