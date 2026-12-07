# Phase 2 — Timeline, Rendering & Long-Form Readiness

**Working branch:** feat/phase2-timeline-render-workflow
**Base:** main
**Current PR:** #23 (draft; not deployed)
**Production baseline:** Phase 1 release 8649370 remains active on OVH.

## Completed in this branch

### Timeline navigation
- Added visible Zoom out, Fit, and Zoom in controls to the timeline status bar.
- Controls dispatch into the existing timeline zoom engine; keyboard shortcuts and existing timeline state remain intact.
- Browser-tested all three actions against an empty project.

### Export readiness
- Added a shared, pure missing-media range check used by both the Export dialog and render engine.
- Export dialog reports empty sequence, missing source media (with names), disabled output streams, or ready-to-export status.
- Export action is disabled when the sequence is empty, referenced media is missing, or no valid output stream is selected.
- Existing render-time guard remains as defense in depth.

### Long-form memory visibility
- Existing waveform cache is bounded by LRU, 64 entries, and 64 MiB. Eviction is memory-only; IndexedDB waveform data is preserved and can be loaded again.
- Added read-only cache statistics (entry count, bytes, configured limits).
- Added a Performance section in Preferences showing waveform cache usage and logical timeline clip count.
- Added a manual one-shot memory sample: prefers the browser origin-scoped memory API where available, falls back to performance.memory where exposed, and otherwise clearly reports unavailable; also captures DOM node count and waveform cache snapshot.
- No timers, telemetry, persistence, network calls, or new permissions. The probe is opt-in and local to the current browser tab.

## Verification on 2026-12-07

- BrainCUT Svelte check: 0 errors, 1 pre-existing unused CSS selector warning in MIAChatPanel.svelte.
- BrainCUT tests: 542 passed, 1 skipped.
- Root application tests: 204 passed.
- Integrated root production build: passed.
- Browser test: timeline zoom controls work; empty timeline is clearly reported and export is disabled.
- Browser test: Preferences shows waveform/cache/timeline figures; manual sample shows DOM count and accurately reports that JS heap is not exposed in this Chromium environment.
- Earlier Phase 2 render smoke test: imported a synthetic 3-second video/audio fixture, inserted the clips, received Ready to export, completed WebM export, and verified VP9 1920x1080 video + Opus 48 kHz audio with ffprobe. No browser errors or failed requests.

## Still required before Phase 2 can be called complete

1. Real Chrome long-form protocol on representative media: ideally at least 30 minutes of 1080p, 20+ clips, and as much 4K footage as is practically available (target 2 hours).
2. Record actual browser/OS/hardware, memory before/during/after repeated scrubbing, DOM/cache counts, seek responsiveness, stalls, and decode failures. Do not infer or fabricate measurements from synthetic fixtures.
3. Re-run the long-form import, edit, save, reopen, playback, and export workflow in a regular Chrome session with the user's representative media.
4. Complete a final production smoke test after the candidate is merged/deployed.

## Explicitly not claimed

- Multi-hour 4K smoothness is NOT VERIFIED until the real-Chrome protocol is run.
- The memory probe does not measure GPU memory or total process memory.
- The synthetic WebM test is a render-path smoke test, not proof of long-form performance.
- This branch is not deployed. Phase 1 production is unchanged.
