<script lang="ts">
  import { onMount } from 'svelte';
  import UnifiedStudio from '#lib/bridge/UnifiedStudio.svelte';
  import { get } from 'svelte/store';
  import { importProject, exportProject } from '#lib/bridge/adapter.ts';
  import { loadProject, editSequence, project as projectStore } from '#lib/project/store.ts';
  import type { SharedAsset, Owner } from '#lib/bridge/shared-project.ts';
  import type { MinuEditProjectV1 } from '#lib/bridge/shared-project.ts';

  // Preview owner; the gateway re-derives/overwrites owner server-side from the session,
  // so this is only used for local director-context assembly.
  const owner: Owner = { tenant_id: 'tenant-demo', owner_id: 'owner-example-demo' };

  // Authorized fictional assets — these match the Radeon bridge owner manifest.
  const authorizedAssets: SharedAsset[] = [
    { asset_id: 'clip-a', kind: 'video', label: 'Shot A (fictional)', duration_s: 6, width: 1080, height: 1920, mime: 'video/mp4' },
    { asset_id: 'clip-b', kind: 'video', label: 'Shot B (fictional)', duration_s: 6, width: 1080, height: 1920, mime: 'video/mp4' },
    { asset_id: 'music-x', kind: 'audio', label: 'Bed (fictional)', duration_s: 20, mime: 'audio/mp4' },
  ];
  // media id == opaque asset id in this preview, so Timeline export resolves directly.
  const resolveAsset = (m: { id: string }) => (authorizedAssets.some((a) => a.asset_id === m.id) ? { assetId: m.id } : null);

  // A three-shot fictional project preloaded into the REAL braincut store, so the Timeline
  // path (edit trims/overlays/gain → export) has content.
  const seed: MinuEditProjectV1 = {
    schema_version: 'minu-edit-project-v1', project_id: 'preview-3shot-0001', title: 'Three-shot fictional',
    owner, canvas: { width: 1080, height: 1920, fps: 30, aspect_ratio: '9:16' },
    assets: authorizedAssets,
    timeline: { duration_s: 12, tracks: [
      { track_id: 'v1', kind: 'video', clips: [
        { clip_id: 'c1', type: 'media', asset_id: 'clip-a', start_s: 0, end_s: 6, trim_in_s: 0, trim_out_s: 6, z_index: 0, transition_out: { kind: 'crossfade', duration_s: 1 } },
        { clip_id: 'c2', type: 'media', asset_id: 'clip-b', start_s: 6, end_s: 12, trim_in_s: 0, trim_out_s: 6, z_index: 0, transition_in: { kind: 'crossfade', duration_s: 1 } },
      ] },
      { track_id: 'ov1', kind: 'overlay', clips: [
        { clip_id: 't1', type: 'text', start_s: 1, end_s: 5, z_index: 1, text: { content: 'Chapter One', font_size: 64, color: '#ffffff', align: 'center', x: 0.1, y: 0.8 } },
      ] },
      { track_id: 'a1', kind: 'audio', clips: [
        { clip_id: 'm1', type: 'media', asset_id: 'music-x', start_s: 0, end_s: 12, trim_in_s: 0, trim_out_s: 12, z_index: 0, gain_db: -6 },
      ] },
    ] },
    export: { container: 'mp4', video_codec: 'h264', audio_codec: 'aac', width: 1080, height: 1920, fps: 30 },
  };

  onMount(() => {
    try {
      const project = importProject(seed, (a) => ({ id: a.asset_id, name: a.label ?? a.asset_id, kind: a.kind, duration: a.duration_s ?? 0, width: a.width ?? 0, height: a.height ?? 0, mimeType: a.mime ?? '' }));
      loadProject(project);
    } catch (e) {
      // surfaced in the UI via an empty timeline; the Director path still works
      console.error('preview seed failed', e);
    }
    // Dev/QA-only test affordance, compiled out of production builds: it only exists when the build
    // was made with VITE_MINU_QA_HOOK=1, so a normal `vite build` strips this block (dead-code
    // elimination of `if (false)`). Lets QA script real clip trims through braincut's store.
    if (import.meta.env.VITE_MINU_QA_HOOK) {
      (window as unknown as { __minuTest?: unknown }).__minuTest = {
        clipCount: () => { const p = get(projectStore); return p ? p.sequences[0].tracks.reduce((n, t) => n + t.clips.length, 0) : 0; },
        trimClip: (clipId: string, inS: number, durS: number) => {
          let hit = false;
          editSequence('test-trim', (seq) => { for (const t of seq.tracks) { const c = t.clips.find((x) => x.id === clipId); if (c) { c.in = inS; c.duration = durS; hit = true; } } });
          return hit;
        },
        exportNow: () => { const p = get(projectStore); return p ? exportProject(p, { owner, resolveAsset }) : null; },
      };
    }
  });
</script>

<svelte:head><title>Minu Unified Studio — isolated preview</title></svelte:head>

<main style="padding:16px;max-width:1200px;margin:0 auto;min-height:100vh;">
  <h1 style="font-size:18px;margin:0 0 4px;">Minu Unified Studio <span style="opacity:.6;font-weight:400;">· isolated preview (test mode)</span></h1>
  <p style="opacity:.6;margin:0 0 16px;font-size:12px;">Private-by-default · publishing mocked · fictional assets only</p>
  <UnifiedStudio {owner} {authorizedAssets} {resolveAsset} />
</main>
